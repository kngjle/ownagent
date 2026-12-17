// 확장 API 의 컴파일 타임 절반 — `npm run check` 가 이 파일까지 타입
// 검사한다(tsconfig.json 의 include). 설정은 각 훅이 이미 받는 객체에 실린다:
// 도구의 `execute(args, api, context)` 는 `api: ToolApi` 의 `api.config` 와
// `api.agent(context)` → `Promise<AgentSnapshot>` 를 읽고, 섹션의
// `render(input, context)` 는 `input.config` 와 `input.agent` 를 읽으며,
// `fetch(request, ctx)` 는 `ctx.config` 를 읽는다. `ExtensionHttpContext` 는
// `subpath`·`run`·`waitUntil`·`config` 이다. `execute` 는 3 인자, `render` 와
// `fetch` 는 2 인자다. `@ts-expect-error` 가 붙은 줄은 오류가 나야 하고, 계약이
// 느슨해져 오류가 사라지면 그 지시문이 미사용으로 남아 `tsc` 가 실패한다.
import type {
	Agent,
	Extension as PiExtension,
	PromptInput as PiPromptInput,
	ToolExecutionApi,
	ToolRegistration
} from "@earendil-works/pi-durable";
import type {
	AgentSnapshot,
	Extension,
	ExtensionHttpContext,
	PromptInput,
	PromptSection,
	Tool,
	ToolApi
} from "../../src/agent/extensions.ts";

let saved: Readonly<Record<string, string>> = {};
let where: string | undefined;
let wholeAgent: AgentSnapshot | undefined;
let wholeInput: PromptInput | undefined;
let wholeApi: ToolApi | undefined;
let wholeHttp: ExtensionHttpContext | undefined;

// 설정과 주소를 api.config 와 api.agent(context) 로 읽는 도구.
const tool: Tool = {
	name: "lookup",
	description: "reads its context",
	parameters: { type: "object", properties: {} },
	execute: async (args, api, context) => {
		saved = api.config;
		const agent: AgentSnapshot = await api.agent(context);
		where = agent.url;
		wholeAgent = agent;
		wholeApi = api;
		return { output: [{ type: "text", text: args === undefined ? "none" : "ok" }] };
	}
};

// execute 는 3 인자다 — 설정은 4번째 인자가 아니라 api.config 로 온다.
type ExecuteParamCount = Parameters<Tool["execute"]>["length"];
type ExecuteTakesThree = [ExecuteParamCount] extends [3] ? ([3] extends [ExecuteParamCount] ? true : false) : false;
const executeTakesThree: ExecuteTakesThree = true;

// api.config 는 항상 있는 Readonly<Record<string, string>> 다(선언한 설정이 없으면 {}).
const toolConfig: (api: ToolApi) => Readonly<Record<string, string>> = (api) => api.config;

// api.agent(context) 는 AgentSnapshot 를 돌려준다 — pi-durable 의 Agent 위에 url 이 있다.
type ApiAgentReturnsAgentSnapshot = Awaited<ReturnType<ToolApi["agent"]>> extends AgentSnapshot ? true : false;
const apiAgentReturnsAgentSnapshot: ApiAgentReturnsAgentSnapshot = true;
const agentSnapshotAssignableToAgent: (agent: AgentSnapshot) => Agent = (agent) => agent;
const toolApiAssignableToToolExecutionApi: (api: ToolApi) => ToolExecutionApi = (api) => api;
// pi-durable 의 Agent 에는 url 이 없다 — AgentSnapshot 가 더해 준 것이다.
// @ts-expect-error Agent 에는 url 이 없다
const plainAgentUrl: string | undefined = (null as unknown as Awaited<ReturnType<ToolExecutionApi["agent"]>>).url;

// 레지스트리는 여전히 평범한 `ToolRegistration` 을 받는다 — 래퍼 타입도 그쪽으로 대입된다.
const asRegistration: ToolRegistration = tool;

// 인자를 모르는 pi-durable 도구는 그대로 `Tool` 이다(하위 호환).
const plainTool: ToolRegistration = {
	name: "plain",
	description: "no context",
	parameters: { type: "object", properties: {} },
	execute: async () => ({ output: [{ type: "text", text: "plain" }] })
};
const compatibleTool: Tool = plainTool;

// 설정과 주소를 input.config 와 input.agent 로 읽는 섹션.
const section: PromptSection = {
	key: "where",
	render: (input, context) => {
		saved = input.config;
		where = input.agent.url;
		wholeAgent = input.agent;
		wholeInput = input;
		return `agent: ${input.agent.url ?? "unknown"}`;
	}
};

// render 는 2 인자다 — 설정은 3번째 인자가 아니라 input.config 로 온다.
type RenderParamCount = Parameters<PromptSection["render"]>["length"];
type RenderTakesTwo = [RenderParamCount] extends [2] ? ([2] extends [RenderParamCount] ? true : false) : false;
const renderTakesTwo: RenderTakesTwo = true;

// input.config 는 항상 있다.
const sectionConfig: (input: PromptInput) => Readonly<Record<string, string>> = (input) => input.config;

// input.agent 는 AgentSnapshot 이고, 입력은 여전히 pi-durable 의 PromptInput 이다.
type PromptInputAgentIsAgentSnapshot = PromptInput["agent"] extends AgentSnapshot
	? AgentSnapshot extends PromptInput["agent"]
		? true
		: false
	: false;
const promptInputAgentIsAgentSnapshot: PromptInputAgentIsAgentSnapshot = true;
const promptInputAssignableToPiPromptInput: (input: PromptInput) => PiPromptInput = (input) => input;

const plainSection: PromptSection = {
	key: "plain",
	render: () => "plain"
};

// 설정과 주소는 읽기 전용으로 온다.
const readonlyConfig = (config: Readonly<Record<string, string>>): Readonly<Record<string, string>> => config;
const readonlyUrl = (agent: AgentSnapshot): string | undefined => agent.url;

// pi-durable 확장 하나가 그대로 ownagent 확장이다 — 새로 필요한 것은 없다.
const piExtension: PiExtension = { name: "plain-extension", tools: [plainTool], sections: [plainSection] };
const carried: Extension = piExtension;

// 도구·섹션·설정을 다 가진 확장 하나.
const full: Extension = {
	name: "full",
	config: [{ key: "channel", label: "Channel" }],
	tools: [tool],
	sections: [section],
	fetch: async (request, ctx) => {
		saved = ctx.config;
		wholeHttp = ctx;
		// @ts-expect-error fetch 의 ctx 에는 agentUrl 이 없다
		where = ctx.agentUrl;
		return Response.json({ path: new URL(request.url).pathname });
	}
};

// 두 인자짜리 fetch 도 그대로 맞는다.
const plainFetch: Extension = {
	name: "plain-fetch",
	fetch: async (request, ctx) => Response.json({ path: new URL(request.url).pathname, sub: ctx.subpath })
};

// fetch 는 2 인자다 — 설정은 3번째 인자가 아니라 ctx.config 로 온다.
type FetchParamCount = Parameters<NonNullable<Extension["fetch"]>>["length"];
type FetchTakesTwo = [FetchParamCount] extends [2] ? ([2] extends [FetchParamCount] ? true : false) : false;
const fetchTakesTwo: FetchTakesTwo = true;

// ctx.config 는 항상 있다.
const httpConfig: (ctx: ExtensionHttpContext) => Readonly<Record<string, string>> = (ctx) => ctx.config;

// 설정 인자를 더 받던 예전 시그니처는 이제 맞지 않는다.
function oldSignatures(): void {
	// @ts-expect-error execute 는 3 인자다 — 4번째 설정 인자가 없다
	void tool.execute({} as never, wholeApi as ToolApi, {} as never, {});
	// @ts-expect-error render 는 2 인자다 — 3번째 설정 인자가 없다
	void section.render(wholeInput as PromptInput, {} as never, {});
	// @ts-expect-error fetch 는 2 인자다 — 3번째 설정 인자가 없다
	void (null as unknown as NonNullable<Extension["fetch"]>)({} as Request, wholeHttp as ExtensionHttpContext, {});
}

// ExtensionHttpContext 는 subpath·run·waitUntil·config 이다.
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type HttpContextKeys = SameKeys<keyof ExtensionHttpContext, "subpath" | "run" | "waitUntil" | "config">;
const httpContextKeys: HttpContextKeys = true;

// @ts-expect-error onConfig 는 없앴다 — 설정은 호출마다 api.config·input.config·ctx.config 로 온다
const withHook: Extension = { name: "hooked", tools: [], onConfig: () => {} };

export {
	agentSnapshotAssignableToAgent,
	apiAgentReturnsAgentSnapshot,
	asRegistration,
	carried,
	compatibleTool,
	executeTakesThree,
	fetchTakesTwo,
	full,
	httpConfig,
	httpContextKeys,
	oldSignatures,
	plainAgentUrl,
	plainFetch,
	plainSection,
	plainTool,
	promptInputAgentIsAgentSnapshot,
	promptInputAssignableToPiPromptInput,
	readonlyConfig,
	readonlyUrl,
	renderTakesTwo,
	section,
	sectionConfig,
	tool,
	toolApiAssignableToToolExecutionApi,
	toolConfig,
	wholeAgent,
	wholeApi,
	wholeHttp,
	wholeInput,
	withHook
};
