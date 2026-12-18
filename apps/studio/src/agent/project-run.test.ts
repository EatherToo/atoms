import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { createScriptedModel, textResponse, toolResponse } from "@atoms/agent-loop/testing";
import { createProject, getProject } from "../store/projectStore";
import { getProjectSnapshot } from "../store/project-snapshot";
import { listMessages } from "../store/messageStore";
import { runAgent } from "./runner";

const question = "报名后需要统一收集信息吗？";
const options = [{label:"只做演示"},{label:"统一收集"}];
const ask = () => toolResponse("ask_user", {questions:[{id:"flow",question,options}]});
const init = (template:string) => toolResponse("init_project", {template,reason:"按数据范围选择"});
const file = "packages/web/src/App.tsx";
const write = (path = file) => toolResponse("write_file",{path,content:"export default function App(){return <main>Hi</main>}"});
const project = () => createProject({name:"test",accent:"#888888"});
const loadTemplate = vi.fn(async () => ({ [file]: "starter", "package.json":"{}" }));

it("stops requesting model output after ask_user until a user replies",async()=>{
  const {id}=await project();
  const adapter=createScriptedModel([ask(),textResponse("do not call")]);
  const stream=vi.spyOn(adapter,"stream");
  await runAgent({projectId:id,text:"报名表"},{adapter,project:{loadTemplate}});
  expect(stream).toHaveBeenCalledTimes(1);
});

it("lets the Agent edit backend adapters and migrations",async()=>{
  const {id}=await project();
  const adapter="packages/api/src/adapters/d1-reservations.ts";
  const migration="packages/api/migrations/0002_reservations.sql";
  const result=await run(id,"共享预约",init("fullstack"),
    toolResponse("write_file",{path:adapter,content:"export const reservations = true;"}),
    toolResponse("write_file",{path:migration,content:"CREATE TABLE reservations (id TEXT);"}));
  expect(result).toMatchObject({ok:true,sourceRevision:1});
  expect((await getProjectSnapshot(id))?.files[adapter]).toContain("reservations");
  expect((await getProjectSnapshot(id))?.files[migration]).toContain("CREATE TABLE reservations");
});

it("gives a fullstack project turn enough budget to get past the old 40-tool limit",async()=>{
  const {id}=await project();
  const calls=Array.from({length:41},()=>write());
  const result=await run(id,"共享预约",init("fullstack"),...calls);
  expect(result).toMatchObject({ok:true,sourceRevision:1});
});

it("lets a project turn exceed the previous 160-tool budget",async()=>{
  const {id}=await project();
  const batch=(count:number,offset:number)=>[
    ...Array.from({length:count},(_,i)=>toolResponse("write_file",{path:file,content:`// version ${offset+i}`}))
      .flatMap(response=>response.slice(0,2)),
    ...textResponse(""),
  ];
  const adapter=createScriptedModel([init("fullstack"),batch(80,0),batch(80,80),batch(1,160),textResponse("完成")]);
  const result=await runAgent({projectId:id,text:"共享预约"},{adapter,project:{loadTemplate}});
  expect(result).toMatchObject({ok:true,sourceRevision:1});
  expect(adapter.requests).toHaveLength(5);
});

it("does not commit a partial snapshot when a project turn hits its step budget",async()=>{
  const {id}=await project();
  const calls=Array.from({length:241},()=>write());
  const result=await run(id,"共享预约",init("fullstack"),...calls);
  expect(result.ok).toBe(false);
  expect(result.error).toMatchObject({code:"STEP_LIMIT"});
  expect((await listMessages(id)).at(-1)).toMatchObject({
    role:"assistant",
    error:{code:"STEP_LIMIT"},
  });
  expect((await listMessages(id)).at(-1)?.text).toContain("模型步骤达到本轮上限");
  expect(await getProjectSnapshot(id)).toBeUndefined();
}, 30_000);

it("lets the Agent edit the Hono app, the Worker entry and build configuration",async()=>{
  const {id}=await project();
  const appPath="packages/api/src/app.ts";
  const workerPath="packages/api/src/worker.ts";
  const configPath="packages/api/wrangler.jsonc";
  const allowed=await run(id,"共享清单",init("fullstack"),write(appPath),
    toolResponse("write_file",{path:workerPath,content:"// worker entry"}),
    toolResponse("write_file",{path:configPath,content:"{}"}));
  expect(allowed.sourceRevision).toBe(1);
  expect((await getProjectSnapshot(id))?.files[appPath]).toContain("Hi");
  expect((await getProjectSnapshot(id))?.files[workerPath]).toBe("// worker entry");
  expect((await getProjectSnapshot(id))?.files[configPath]).toBe("{}");
});
function run(projectId:string,text:string,...calls:ReturnType<typeof toolResponse>[]){
  const adapter = createScriptedModel([...calls,textResponse("完成")]);
  return runAgent({projectId,text},{adapter, project:{loadTemplate}});
}

it("pauses the turn before writing a template and restores the unanswered question", async()=>{
  const {id}=await project();
  loadTemplate.mockClear();
  const result=await run(id,"做一个报名表",ask(),init("frontend"),write());
  expect(result).toMatchObject({ok:true,awaitingAnswer:true});
  expect(loadTemplate).not.toHaveBeenCalled();
  expect(await getProjectSnapshot(id)).toBeUndefined();
  expect((await getProject(id))?.clarification?.questions[0]).toEqual({id:"flow",question,options});
  expect((await listMessages(id)).at(-1)?.text).toContain(question);
});

it.each(["frontend","fullstack"] as const)("commits one %s snapshot after the reply", async(template)=>{
  const {id}=await project();
  await run(id,"做一个报名表",ask());
  const result=await run(id,template==="frontend"?"只做演示":"统一收集",init(template),write());
  expect(result).toMatchObject({ok:true,sourceRevision:1});
  expect(await getProjectSnapshot(id)).toMatchObject({template,files:{[file]:expect.stringContaining("Hi")}});
  expect((await getProject(id))?.clarification).toBeUndefined();
});

it("guards dependency directories and lockfiles and rejects partial updates",async()=>{
  const {id}=await project();
  const result=await run(id,"本机清单",init("frontend"),write(),write("pnpm-lock.yaml"));
  expect(result.error?.code).toBe("SOURCE_PROTECTED");
  expect(await getProjectSnapshot(id)).toBeUndefined();
});

it.each(["node_modules/pkg/index.ts","packages/web/node_modules/pkg/index.ts","dist/index.html","packages/web/dist/index.html",".git/config","a/.git/config"])("rejects blocked source path %s",async(path)=>{
  const {id}=await project();
  const result=await run(id,"本机清单",init("frontend"),write(path));
  expect(result.error?.code).toBe("SOURCE_PROTECTED");
});

it("allows environment, npm config, logs and package config files",async()=>{
  const {id}=await project();
  const paths=[".env.local",".npmrc","logs/agent.log","package.json","packages/web/vite.config.ts","packages/api/wrangler.jsonc"];
  const result=await run(id,"共享清单",init("fullstack"),
    ...paths.map(path=>toolResponse("write_file",{path,content:"updated"})));
  expect(result).toMatchObject({ok:true,sourceRevision:1});
  const saved=(await getProjectSnapshot(id))?.files;
  for(const path of paths) expect(saved?.[path]).toBe("updated");
});

it("applies targeted edits against the last committed revision",async()=>{
  const {id}=await project();
  await run(id,"本机清单",init("frontend"),write());
  await run(id,"改成 Hello",toolResponse("edit_file",{path:file,before:"Hi",after:"Hello"}));
  expect(await getProjectSnapshot(id)).toMatchObject({revision:2,files:{[file]:expect.stringContaining("Hello")}});
});

it("lets the Agent update the generated app README without exposing build configuration",async()=>{
  const {id}=await project();
  const result=await run(id,"本机清单",init("frontend"),toolResponse("write_file",{path:"README.md",content:"# My tasks"}));
  expect(result).toMatchObject({ok:true,sourceRevision:1});
  expect((await getProjectSnapshot(id))?.files["README.md"]).toBe("# My tasks");
});
