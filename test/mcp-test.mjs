#!/usr/bin/env node
// MCP 서버 instructions 시험:
//   node test/mcp-test.mjs
//  - handshake 의 `instructions` 를 서버마다 하나의 시스템 프롬프트 섹션으로 넘겨
//    모델이 서버가 말한 사용법을 읽게 한다(도구 이름은 그대로 `mcp__<id>__<tool>`).
//  - instructions 가 없는 서버는 빈 섹션을 만들지 않는다.
//  - 옛 `mcp_servers` 표(instructions 열 없음)도 그대로 열리고, 읽은 행은 `instructions: null` 이다.
//  - 연결이 끊긴 뒤(refresh 실패)에도 저장된 instructions 로 프롬프트를 유지한다.
//  - /_export → /_import: instructions 가 스냅샷을 따라 옮겨지고, 옛 스냅샷(필드 없음)도 가져온다.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { Mcp, SqlMcpStore } from "../src/agent/mcp.ts";
import { exportSnapshot, importSnapshot } from "../src/agent/ownership.ts";

let passed = 0;
const failures = [];
function check(name, condition, detail) {
	if (condition) {
		passed += 1;
		console.log(`  ok   ${name}`);
		return;
	}
	failures.push(name);
	console.log(`  FAIL ${name}${detail === undefined ? "" : ` — ${detail}`}`);
}

const INSTRUCTIONS = "Look up the page with `search` before answering anything about the wiki.";

/**
 * A tiny MCP server over streamable HTTP, enough for the client this agent uses:
 * `initialize` (with `instructions` when given), `notifications/initialized`,
 * `tools/list`. A GET asks for the SSE stream this server does not keep (405), so
 * the client falls back to plain responses.
 */
async function fakeMcp(options = {}) {
	const seen = [];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => (body += chunk));
		req.on("end", () => {
			if (req.method === "GET") {
				res.writeHead(405, { Allow: "POST" }).end();
				return;
			}
			if (req.method === "DELETE") {
				res.writeHead(200).end();
				return;
			}
			const message = body === "" ? undefined : JSON.parse(body);
			seen.push(message?.method ?? req.method);
			if (message === undefined || message.id === undefined) {
				res.writeHead(202).end();
				return;
			}
			const reply = (result) => {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
			};
			if (message.method === "initialize") {
				reply({
					protocolVersion: "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: options.name ?? "fake", version: "1.0.0" },
					...(options.instructions === undefined ? {} : { instructions: options.instructions })
				});
				return;
			}
			if (message.method === "tools/list") {
				reply({
					tools: [{ name: "search", description: "Search the wiki", inputSchema: { type: "object", properties: {} } }]
				});
				return;
			}
			res.writeHead(404, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no such method" } }));
		});
	});
	await new Promise((settle) => server.listen(0, "127.0.0.1", settle));
	const { port } = server.address();
	return {
		url: `http://127.0.0.1:${port}/mcp`,
		seen,
		/** Change what the next handshake answers: new instructions, or none. */
		set: (next) => Object.assign(options, next),
		close: () => new Promise((settle) => server.close(settle))
	};
}

let nextPort = 4390;
/** A URL nothing listens on, so a refresh fails fast with ECONNREFUSED. */
function deadUrl() {
	nextPort += 1;
	return `http://127.0.0.1:${nextPort}/mcp`;
}

/** `McpSql` over one `node:sqlite` database, as the Node runtime's adapter is. */
function sqlOf(db) {
	return {
		exec(query, ...bindings) {
			const statement = db.prepare(query);
			const rows = bindings.length === 0 ? statement.all() : statement.all(...bindings);
			return { toArray: () => rows };
		}
	};
}

/** The one section `extensionName` adds to the prompt, rendered as the harness renders it. */
async function renderedSections(registry, extensionName) {
	const sections = registry.snapshot().sections().filter((entry) => entry.extension.name === extensionName);
	const rendered = [];
	for (const { section } of sections) {
		const text = await section.render({}, {});
		if (text !== undefined) rendered.push({ key: section.key, text });
	}
	return rendered;
}

// ── instructions 가 있으면 프롬프트 섹션으로 간다 ────────────────────────
{
	const server = await fakeMcp({ instructions: INSTRUCTIONS });
	const db = new DatabaseSync(":memory:");
	const registry = createRegistry();
	const store = new SqlMcpStore(sqlOf(db));
	const mcp = new Mcp(store, registry);

	const state = await mcp.add({ name: "wiki", url: server.url });
	const row = state.servers[0];
	check("서버가 연결된다", row?.status === "connected", JSON.stringify(row));
	check("도구가 서버 이름으로 설치된다", row?.tools.includes("search") === true, JSON.stringify(row?.tools));
	check("도구 이름은 mcp__<id>__<tool> 이다", mcp && registry.snapshot().tools().some((entry) => entry.tool.name === `mcp__${row.id}__search`));

	const sections = await renderedSections(registry, `mcp:${row.id}`);
	check("instructions 가 프롬프트 섹션이 된다", sections.length === 1, JSON.stringify(sections.map((one) => one.key)));
	check("섹션 키는 서버 namespace 다", sections[0]?.key === `mcp_${row.id}`, sections[0]?.key);
	check(
		"섹션 텍스트가 서버가 준 지시문을 담는다",
		sections[0]?.text.includes(INSTRUCTIONS) && sections[0].text.includes("wiki MCP server"),
		sections[0]?.text
	);

	const saved = await store.get(row.id);
	check("instructions 가 서버 행에 저장된다", saved?.instructions === INSTRUCTIONS, JSON.stringify(saved?.instructions));

	// The saved text is what a wake installs, with no handshake at all.
	const woken = createRegistry();
	await new Mcp(store, woken).restore();
	const restored = await renderedSections(woken, `mcp:${row.id}`);
	check("연결 없이 깨어나도 저장된 instructions 로 프롬프트를 만든다", restored[0]?.text.includes(INSTRUCTIONS), JSON.stringify(restored));

	// Reconnect after the server changed its note: the prompt follows the new text.
	const updated = "Ask `search` once per question; the page number is the second argument.";
	server.set({ instructions: updated });
	await mcp.refresh();
	check("다시 연결하면 새 instructions 로 바뀐다", (await store.get(row.id))?.instructions === updated);
	const after = await renderedSections(registry, `mcp:${row.id}`);
	check("바뀐 지시문이 프롬프트 섹션에 오른다", after[0]?.text.includes(updated) && !after[0].text.includes(INSTRUCTIONS), JSON.stringify(after));

	await mcp.remove(row.id);
	check("서버를 지우면 섹션도 사라진다", (await renderedSections(registry, `mcp:${row.id}`)).length === 0);
	await server.close();
	db.close();
}

// ── instructions 가 없으면 빈 섹션을 만들지 않는다 ──────────────────────
{
	const server = await fakeMcp({});
	const db = new DatabaseSync(":memory:");
	const registry = createRegistry();
	const store = new SqlMcpStore(sqlOf(db));
	const mcp = new Mcp(store, registry);

	const state = await mcp.add({ name: "bare", url: server.url });
	const row = state.servers[0];
	check("instructions 없는 서버도 연결된다", row?.status === "connected", JSON.stringify(row));
	check("빈 섹션을 만들지 않는다", (await renderedSections(registry, `mcp:${row.id}`)).length === 0);
	check("저장된 값도 null 이다", (await store.get(row.id))?.instructions === null, JSON.stringify((await store.get(row.id))?.instructions));

	await server.close();
	db.close();
}

// ── 연결이 끊겨도 저장된 instructions 를 지우지 않는다 ──────────────────
{
	const db = new DatabaseSync(":memory:");
	const registry = createRegistry();
	const store = new SqlMcpStore(sqlOf(db));
	await store.put({
		id: "srv_gone",
		name: "wiki",
		url: deadUrl(),
		headers: "{}",
		enabled: 1,
		tools: JSON.stringify([{ name: "search", inputSchema: { type: "object", properties: {} } }]),
		instructions: INSTRUCTIONS,
		error: null,
		updated_at: 1
	});
	const mcp = new Mcp(store, registry);
	await mcp.restore();
	const state = await mcp.refresh();
	check("닿지 않는 서버는 error 로 남는다", state.servers[0]?.status === "error", JSON.stringify(state.servers[0]));
	check("실패해도 저장된 instructions 는 그대로다", (await store.get("srv_gone"))?.instructions === INSTRUCTIONS);
	const sections = await renderedSections(registry, "mcp:srv_gone");
	check("실패해도 캐시된 instructions 로 프롬프트를 유지한다", sections[0]?.text.includes(INSTRUCTIONS), JSON.stringify(sections));
	db.close();
}

// ── 옛 표(instructions 열 없음)를 열어도 깨지지 않는다 ──────────────────
{
	const db = new DatabaseSync(":memory:");
	db.exec(
		"CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, headers TEXT NOT NULL, enabled INTEGER NOT NULL, tools TEXT NOT NULL, error TEXT, updated_at INTEGER NOT NULL)"
	);
	db.prepare("INSERT INTO mcp_servers (id, name, url, headers, enabled, tools, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
		"srv_old",
		"old",
		"https://example.com/mcp",
		"{}",
		1,
		"[]",
		null,
		1
	);
	const store = new SqlMcpStore(sqlOf(db));
	const columns = db.prepare("PRAGMA table_info(mcp_servers)").all().map((column) => column.name);
	check("옛 표에 instructions 열을 더한다", columns.includes("instructions"), columns.join(", "));
	check("옛 행은 instructions 없이(null) 읽힌다", (await store.get("srv_old"))?.instructions === null);
	const listed = await store.list();
	check("목록도 그대로 읽는다", listed.length === 1 && listed[0].name === "old", JSON.stringify(listed));

	await store.put({ ...listed[0], instructions: INSTRUCTIONS });
	check("더한 열에 값을 쓴다", (await store.get("srv_old"))?.instructions === INSTRUCTIONS);
	db.close();
}

// ── 옮기기: instructions 가 스냅샷을 따라간다 ───────────────────────────
{
	const ownOf = (store) => ({
		storage: new MemoryStorage(),
		threads: {
			conversation: async () => undefined,
			link: async () => undefined,
			list: async () => [],
			state: async () => ({}),
			saveState: async () => undefined,
			titles: async () => new Map(),
			saveTitle: async () => undefined
		},
		mcp: store
	});

	const source = new SqlMcpStore(sqlOf(new DatabaseSync(":memory:")));
	await source.put({
		id: "srv_1",
		name: "wiki",
		url: "https://example.com/mcp",
		headers: "{}",
		enabled: 1,
		tools: "[]",
		instructions: INSTRUCTIONS,
		error: null,
		updated_at: 1
	});
	const snapshot = await exportSnapshot(ownOf(source), {});
	check("스냅샷이 instructions 를 담는다", snapshot.mcp[0]?.instructions === INSTRUCTIONS, JSON.stringify(snapshot.mcp));

	const target = new SqlMcpStore(sqlOf(new DatabaseSync(":memory:")));
	const result = await importSnapshot(ownOf(target), JSON.parse(JSON.stringify(snapshot)));
	check("가져오기가 서버를 옮긴다", result.mcp === 1, JSON.stringify(result));
	check("옮긴 서버가 instructions 를 지킨다", (await target.get("srv_1"))?.instructions === INSTRUCTIONS);

	// An agent moved from a build before the field existed: its rows have no `instructions`.
	const older = new SqlMcpStore(sqlOf(new DatabaseSync(":memory:")));
	const olderSnapshot = JSON.parse(JSON.stringify(snapshot));
	delete olderSnapshot.mcp[0].instructions;
	const olderResult = await importSnapshot(ownOf(older), olderSnapshot);
	check("옛 스냅샷의 서버도 가져온다", olderResult.mcp === 1, JSON.stringify(olderResult));
	check("옛 스냅샷의 서버는 instructions null 이다", (await older.get("srv_1"))?.instructions === null);
}

console.log(`\n${passed} 통과, ${failures.length} 실패`);
if (failures.length > 0) {
	for (const name of failures) console.log(`  - ${name}`);
	process.exit(1);
}
