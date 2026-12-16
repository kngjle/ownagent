// 확장 API 의 컴파일 타임 절반 — `npm run check` 가 이 파일까지 타입
// 검사한다(tsconfig.json 의 include). 도구의 `execute()` 는 `api: OwnToolApi`
// (`api.agent(context)` → `Promise<OwnAgent>`)와 설정(선택적 4번째 인자)을 받고,
// 섹션의 `render()` 는 `input: OwnPromptInput`(`input.agent` → `OwnAgent`)과
// 설정(선택적 3번째 인자)을 받으며, `fetch` 는 설정을 선택적 3번째 인자로
// 받는다. `ExtensionHttpContext` 에는 `subpath`·`run`·`waitUntil` 뿐이다.
// `@ts-expect-error` 가 붙은 줄은 오류가 나야 하고, 계약이 느슨해져 오류가
// 사라지면 그 지시문이 미사용으로 남아 `tsc` 가 실패한다.
import type {
	Agent,
	Extension,
	PromptInput,
	ToolExecutionApi,
	ToolRegistration
} from "@earendil-works/pi-durable";
import type {
	ExtensionHttpContext,
	OwnAgent,
	OwnExtension,
	OwnPromptInput,
	OwnPromptSection,
	OwnTool,
	OwnToolApi
} from "../../src/agent/extensions.ts";

let saved: Readonly<Record<string, string>> = {};
let where: string | undefined;
let wholeAgent: OwnAgent | undefined;
let wholeInput: OwnPromptInput | undefined;
let wholeApi: OwnToolApi | undefined;
let wholeHttp: ExtensionHttpContext | undefined;

// 설정과 주소를 4번째 인자와 api.agent(context) 로 읽는 도구.
const tool: OwnTool = {
	name: "lookup",
	description: "reads its context",
	parameters: { type: "object", properties: {} },
	execute: async (args, api, context, config) => {
		saved = config ?? {};
		const agent: OwnAgent = await api.agent(context);
		where = agent.url;
		wholeAgent = agent;
		wholeApi = api;
		return { output: [{ type: "text", text: args === undefined ? "none" : "ok" }] };
	}
};

// 4번째 인자는 선택적이다: 세 인자로 부르는 도구 호출과 예전 시그니처가 그대로 맞는다.
type FourthIsOptional = Parameters<OwnTool["execute"]> extends [
	unknown,
	OwnToolApi,
	unknown,
	Readonly<Record<string, string>>?
]
	? true
	: false;
const fourthIsOptional: FourthIsOptional = true;

// api.agent(context) 는 OwnAgent 를 돌려준다 — pi-durable 의 Agent 위에 url 이 있다.
type ApiAgentReturnsOwnAgent = Awaited<ReturnType<OwnToolApi["agent"]>> extends OwnAgent ? true : false;
const apiAgentReturnsOwnAgent: ApiAgentReturnsOwnAgent = true;
const ownAgentAssignableToAgent: (agent: OwnAgent) => Agent = (agent) => agent;
const ownToolApiAssignableToToolExecutionApi: (api: OwnToolApi) => ToolExecutionApi = (api) => api;
// pi-durable 의 Agent 에는 url 이 없다 — OwnAgent 가 더해 준 것이다.
// @ts-expect-error Agent 에는 url 이 없다
const plainAgentUrl: string | undefined = (null as unknown as Awaited<ReturnType<ToolExecutionApi["agent"]>>).url;

// 레지스트리는 여전히 평범한 `ToolRegistration` 을 받는다 — 래퍼 타입도 그쪽으로 대입된다.
const asRegistration: ToolRegistration = tool;

// 인자를 모르는 pi-durable 도구는 그대로 `OwnTool` 이다(하위 호환).
const plainTool: ToolRegistration = {
	name: "plain",
	description: "no context",
	parameters: { type: "object", properties: {} },
	execute: async () => ({ output: [{ type: "text", text: "plain" }] })
};
const compatibleTool: OwnTool = plainTool;

// 설정과 주소를 3번째 인자와 input.agent 로 읽는 섹션.
const section: OwnPromptSection = {
	key: "where",
	render: (input, context, config) => {
		saved = config ?? {};
		where = input.agent.url;
		wholeAgent = input.agent;
		wholeInput = input;
		return `agent: ${input.agent.url ?? "unknown"}`;
	}
};

// 여기서도 3번째 인자는 선택적이고, 두 인자짜리 섹션이 그대로 들어간다.
type ThirdIsOptional = Parameters<OwnPromptSection["render"]> extends [
	OwnPromptInput,
	unknown,
	Readonly<Record<string, string>>?
]
	? true
	: false;
const thirdIsOptional: ThirdIsOptional = true;

// input.agent 는 OwnAgent 이고, 입력은 여전히 PromptInput 이다.
type PromptInputAgentIsOwnAgent = OwnPromptInput["agent"] extends OwnAgent
	? OwnAgent extends OwnPromptInput["agent"]
		? true
		: false
	: false;
const promptInputAgentIsOwnAgent: PromptInputAgentIsOwnAgent = true;
const ownPromptInputAssignableToPromptInput: (input: OwnPromptInput) => PromptInput = (input) => input;

const plainSection: OwnPromptSection = {
	key: "plain",
	render: () => "plain"
};

// 설정과 주소는 읽기 전용으로 온다.
const readonlyConfig = (config: Readonly<Record<string, string>>): Readonly<Record<string, string>> => config;
const readonlyUrl = (agent: OwnAgent): string | undefined => agent.url;

// pi-durable 확장 하나가 그대로 ownagent 확장이다 — 새로 필요한 것은 없다.
const piExtension: Extension = { name: "plain-extension", tools: [plainTool], sections: [plainSection] };
const carried: OwnExtension = piExtension;

// 도구·섹션·설정을 다 가진 확장 하나.
const full: OwnExtension = {
	name: "full",
	config: [{ key: "channel", label: "Channel" }],
	tools: [tool],
	sections: [section],
	fetch: async (request, ctx, config) => {
		saved = config ?? {};
		wholeHttp = ctx;
		// @ts-expect-error fetch 의 ctx 에는 config 가 없다 — 설정은 3번째 인자로 온다
		saved = ctx.config;
		// @ts-expect-error fetch 의 ctx 에는 agentUrl 이 없다
		where = ctx.agentUrl;
		return Response.json({ path: new URL(request.url).pathname });
	}
};

// 두 인자짜리 fetch 도 그대로 맞는다(설정 인자는 선택적).
const plainFetch: OwnExtension = {
	name: "plain-fetch",
	fetch: async (request, ctx) => Response.json({ path: new URL(request.url).pathname, sub: ctx.subpath })
};

// ExtensionHttpContext 는 subpath·run·waitUntil 뿐이다.
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type HttpContextKeys = SameKeys<keyof ExtensionHttpContext, "subpath" | "run" | "waitUntil">;
const httpContextKeys: HttpContextKeys = true;

// @ts-expect-error onConfig 는 없앴다 — 설정은 이제 호출마다 인자로 온다
const withHook: OwnExtension = { name: "hooked", tools: [], onConfig: () => {} };

export {
	apiAgentReturnsOwnAgent,
	asRegistration,
	carried,
	compatibleTool,
	fourthIsOptional,
	full,
	httpContextKeys,
	ownAgentAssignableToAgent,
	ownPromptInputAssignableToPromptInput,
	ownToolApiAssignableToToolExecutionApi,
	plainAgentUrl,
	plainFetch,
	plainSection,
	plainTool,
	promptInputAgentIsOwnAgent,
	readonlyConfig,
	readonlyUrl,
	section,
	thirdIsOptional,
	tool,
	wholeAgent,
	wholeApi,
	wholeHttp,
	wholeInput,
	withHook
};
