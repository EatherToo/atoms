import type { AgentTool } from "@atoms/agent-loop";
import { AtomsError } from "../lib/errors";
import { sourceEntries } from "../lib/project-files";
import { getProjectSnapshot } from "../store/project-snapshot";
import { getProject, setClarification } from "../store/projectStore";
import type { Clarification, ProjectTemplate } from "../store/types";

export interface ProjectHooks {
  loadTemplate(template: ProjectTemplate): Promise<Record<string, string>>;
}

const string = {type:"string", minLength:1};
const object = (properties:Record<string,unknown>) => ({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const questions = {type:"array",minItems:1,maxItems:3,items:object({
  id:string,question:{...string,maxLength:300},options:{type:"array",maxItems:5,items:object({label:{...string,maxLength:120}})},
})};
const blockedDirectories = new Set(["node_modules", "dist", ".git"]);

function canWrite(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  return !parts.some(part => blockedDirectories.has(part)) && parts[parts.length - 1] !== "pnpm-lock.yaml";
}

export async function projectTurn(projectId:string, hooks:ProjectHooks) {
  const current = await getProjectSnapshot(projectId);
  const pending = (await getProject(projectId))?.clarification;
  let template = current?.template;
  let files = {...current?.files};
  let reason = "修改工程";
  let dirty = false;
  let failure: AtomsError | undefined;
  let clarification: Clarification | undefined;
  const prompt = `你负责生成并维护 pnpm monorepo 应用，使用 Vite 7、React 19、TypeScript、Zustand、Radix UI、Tailwind 4。
根据用户的业务需求自动判断模板，绝不要求用户选择技术栈。展示、纯本机保存用 frontend，共享记录、跨设备同步或服务端校验用 fullstack (Hono + D1)。
信息不够或矛盾时必须先单独调用 ask_user 询问具体使用场景（如报名表是演示还是收集数据），等待回复前禁止初始化或写入。明确时直接行动。
新建先 init_project，已有工程先 list_files。阅读相应项目源码和依赖，再用工具编辑所有需要的业务文件，替换与需求无关的示例。除 node_modules、dist、.git 目录和 pnpm-lock.yaml 外，项目文件都允许修改（包括适配器、迁移、Worker 入口、构建配置和测试）。不能跨包导入内部源码。全栈通过 /api/v1 调用。不要请求外部网络，不在对话中输出源码或 HTML。最后简短说明实际变更。
当前工程：${template ?? "未初始化"}。${pending ? `上次 ask_user 的问题为 ${JSON.stringify(pending.questions)}。本轮用户消息是补充回答，未澄清则继续询问。` : ""}`;

  function tool(name:string,description:string,properties:Record<string,unknown>,
    action:(input:Record<string,string>,id:string)=>unknown, read=false):AgentTool {
    return {name,description,inputSchema:object(properties),execution:"exclusive",effect:read?"read":"write",
      async execute(input,context){
        try {
          if (clarification) return {outcome:"succeeded",content:"等待用户回答，停止本轮。"};
          if (failure) throw failure;
          const result = await action(input as Record<string,string>,context.invocationId);
          return {outcome:"succeeded",content:JSON.stringify(result)};
        } catch (error) {
          failure = error instanceof AtomsError ? error : new AtomsError("PROJECT_TOOL_FAILED","工程操作失败");
          return {outcome:"failed",content:failure.message};
        }
      }};
  }
  function change(path:string, content?:string) {
    if (!template || !canWrite(path)) {
      throw new AtomsError("SOURCE_PROTECTED",`受管路径不可修改：${path}`);
    }
    if (content === undefined) delete files[path];
    else files[path]=content;
    sourceEntries(files);
    dirty = true;
    return {path};
  }
  const list = () => Object.keys(files).sort();
  const tools = [
    tool("ask_user","询问决定业务行为的关键问题，不询问技术选型",{questions},async(input,invocationId)=>{
      clarification = {invocationId,questions:input.questions as unknown as Clarification["questions"]};
      await setClarification(projectId,clarification);
      return {status:"needs_clarification"};
    }),
    tool("init_project","在内存中创建工程模板",{template:{enum:["frontend","fullstack"],type:"string"},reason:string},async args=>{
      if (template) throw new AtomsError("TEMPLATE_MISMATCH","已有工程，不可重复初始化");
      template=args.template as ProjectTemplate;
      files={...await hooks.loadTemplate(template)};
      reason=args.reason!;
      return list();
    }),
    tool("list_files","列出当前工程文件",{},list,true),
    tool("read_file","读取一个文件",{path:string},({path})=>Object.hasOwn(files,path!)?files[path!]!.slice(0,64000):null,true),
    tool("search_code","按原文搜索源码文件",{query:string},({query})=>list().filter(path=>files[path]!.includes(query!)),true),
    tool("write_file","创建或重写业务文件",{path:string,content:string},({path,content})=>change(path!,content!)),
    tool("delete_file","删除业务文件",{path:string},({path})=>change(path!)),
    tool("edit_file","精确替换唯一匹配片段",{path:string,before:string,after:{type:"string"}},({path,before,after})=>{
      const parts=files[path!]?.split(before!);
      if (parts?.length!==2) throw new AtomsError("EDIT_CONFLICT","需要唯一匹配的源码片段");
      return change(path!,parts.join(after!));
    }),
  ];
  return {tools,prompt,state:()=>({failure,clarification,dirty,template,files,reason,baseRevision:current?.revision??0})};
}
