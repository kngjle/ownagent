// `onConfig` 계약의 컴파일 타임 절반 — `npm run check` 가 이 파일까지 타입 검사한다
// (tsconfig.json 의 include). 훅은 동기 전용이라 프라미스를 돌려주는 훅은 타입 오류여야
// 하고, 설정을 기억하는 평범한 동기 훅은 그대로 통과해야 한다. `@ts-expect-error` 가
// 붙은 줄은 오류가 나야 하고, 타입이 느슨해져 오류가 사라지면 그 지시문이 미사용으로
// 남아 `tsc` 가 실패한다.
//
// 두 번째 인자(에이전트가 대답한 주소)는 뒤에 붙은 것이라, 예전처럼 한 인자만 받는
// 훅도, 둘 다 받는 훅도 통과해야 한다.
import type { OwnExtension } from "../../src/agent/extensions.ts";

type Hook = NonNullable<OwnExtension["onConfig"]>;

let saved: Readonly<Record<string, string>> = {};
let where: string | undefined;

// 설정을 기억하는 보통 모양 — 블록 본문 화살표 함수.
const arrow: Hook = (config) => {
	saved = config;
};

// 메서드 축약형도 같은 계약으로 통과한다.
const shorthand: OwnExtension = {
	name: "shorthand",
	tools: [],
	onConfig(config) {
		saved = config;
	}
};

// 주소까지 받는 훅은 둘째 인자에서 읽는다.
const withContext: Hook = (config, context) => {
	saved = config;
	where = context.agentUrl;
};

// 메서드 축약형으로도 둘째 인자를 받는다.
const contextual: OwnExtension = {
	name: "contextual",
	tools: [],
	onConfig(config, context) {
		saved = config;
		where = context.agentUrl;
	}
};

// 설정에 관심 없는 훅은 인자를 하나도 받지 않아도 된다.
const silent: Hook = () => {};

// @ts-expect-error async 훅은 프라미스를 돌려주므로 동기 계약이 거부한다
const asyncHook: Hook = async () => {};

// @ts-expect-error 주소를 받는 훅도 동기여야 한다
const asyncContextualHook: Hook = async (config, context) => {
	where = context.agentUrl;
};

// @ts-expect-error 본문이 프라미스를 돌려줘도 마찬가지다
const promiseHook: Hook = () => Promise.resolve();

// @ts-expect-error async 훅은 확장 객체에 붙일 때도 거부된다
const asyncExtension: OwnExtension = { name: "async", tools: [], onConfig: async () => {} };

export { arrow, asyncContextualHook, asyncExtension, asyncHook, contextual, promiseHook, shorthand, silent, withContext };
