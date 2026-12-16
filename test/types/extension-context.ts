// 래퍼 컨텍스트(`ExtensionContext`) 계약의 컴파일 타임 절반 — `npm run check` 가
// 이 파일까지 타입 검사한다(tsconfig.json 의 include). 확장의 도구는 `execute()` 의
// 4번째, 섹션은 `render()` 의 3번째 인자로 `{ config, agent }` 를 선택적으로 받고,
// 그 인자를 모르는 pi-durable 도구·섹션도 그대로 대입돼야 한다. `@ts-expect-error`
// 가 붙은 줄은 오류가 나야 하고, 계약이 느슨해져 오류가 사라지면 그 지시문이 미사용
// 으로 남아 `tsc` 가 실패한다.
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import type {
	ExtensionContext,
	OwnExtension,
	OwnPromptSection,
	OwnTool
} from "../../src/agent/extensions.ts";

let saved: Readonly<Record<string, string>> = {};
let where: string | undefined;
let whole: ExtensionContext | undefined;

// 설정과 주소를 4번째 인자로 읽는 도구.
const tool: OwnTool = {
	name: "lookup",
	description: "reads its context",
	parameters: { type: "object", properties: {} },
	execute: async (args, api, context, ext) => {
		saved = ext?.config ?? {};
		where = ext?.agent.url;
		whole = ext;
		return { output: [{ type: "text", text: args === undefined ? "none" : "ok" }] };
	}
};

// 4번째 인자는 선택적이다: 세 인자로 부르는 도구 호출과 예전 시그니처가 그대로 맞는다.
type FourthIsOptional = Parameters<OwnTool["execute"]> extends [unknown, unknown, unknown, ExtensionContext?]
	? true
	: false;
const fourthIsOptional: FourthIsOptional = true;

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

// 설정과 주소를 3번째 인자로 읽는 섹션.
const section: OwnPromptSection = {
	key: "where",
	render: (input, context, ext) => `agent: ${ext?.agent.url ?? "unknown"}`
};

// 여기서도 3번째 인자는 선택적이고, 두 인자짜리 섹션이 그대로 들어간다.
type ThirdIsOptional = Parameters<OwnPromptSection["render"]> extends [unknown, unknown, ExtensionContext?]
	? true
	: false;
const thirdIsOptional: ThirdIsOptional = true;
const plainSection: OwnPromptSection = {
	key: "plain",
	render: () => "plain"
};

// `config` 와 `agent` 는 읽기 전용으로 온다.
const readonlyConfig = (ext: ExtensionContext): Readonly<Record<string, string>> => ext.config;
const readonlyUrl = (ext: ExtensionContext): string | undefined => ext.agent.url;

// pi-durable 확장 하나가 그대로 ownagent 확장이다 — 새로 필요한 것은 없다.
const piExtension: Extension = { name: "plain-extension", tools: [plainTool], sections: [plainSection] };
const carried: OwnExtension = piExtension;

// 도구·섹션·설정을 다 가진 확장 하나.
const full: OwnExtension = {
	name: "full",
	config: [{ key: "channel", label: "Channel" }],
	tools: [tool],
	sections: [section],
	fetch: async (request, ctx) => {
		// `fetch` 는 그대로다: 설정만 있고, 주소는 요청 자신의 URL 로 안다.
		saved = ctx.config;
		// @ts-expect-error fetch 의 ctx 에는 agentUrl 이 없다
		where = ctx.agentUrl;
		return Response.json({ path: new URL(request.url).pathname });
	}
};

// @ts-expect-error onConfig 는 없앴다 — 설정은 이제 호출마다 인자로 온다
const withHook: OwnExtension = { name: "hooked", tools: [], onConfig: () => {} };

export {
	asRegistration,
	carried,
	compatibleTool,
	fourthIsOptional,
	full,
	plainSection,
	plainTool,
	readonlyConfig,
	readonlyUrl,
	section,
	thirdIsOptional,
	tool,
	withHook
};
