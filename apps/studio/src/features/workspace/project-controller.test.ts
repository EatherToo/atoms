import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { createProject, setClarification } from "../../store/projectStore";
import { listQueued } from "../../store/messageStore";
import { runAgent } from "../../agent/runner";
import { queueProjectMessage, resumeQueuedRun, startProjectRun } from "./run-controller";

vi.mock("../../agent/runner", () => ({runAgent:vi.fn(async()=>({ok:true,awaitingAnswer:true}))}));
vi.mock("../../agent/title",()=>({autoNameProject:vi.fn()}));

it("registers the engineering template loader for workspace builds",async()=>{
  const project = await createProject({name:"test",accent:"#123456"});
  await startProjectRun({projectId:project.id,text:"一个计算器"});
  expect(runAgent).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({project:{loadTemplate:expect.any(Function)}}));
});

it("does not treat queued messages as replies after refreshing an unanswered question",async()=>{
  const {id}=await createProject({name:"test",accent:"#123456"});
  await setClarification(id,{invocationId:"call",questions:[{id:"storage",question:"保存在哪？",options:[]}]});
  await queueProjectMessage(id,"改成蓝色");
  await resumeQueuedRun(id);
  expect(await listQueued(id)).toHaveLength(1);
});
