/**
 * The extensions a build can switch: each one is a pi-durable `Extension`
 * bundled into the deployment at build or deploy time
 * (`ownagent create --ext <pkg|path>`, repeatable), or one of the built-ins
 * `ownagent` carries itself (`coding-tools`, `tool-search`, `codemode`), and each
 * has a switch the web UI turns on or off while the agent runs.
 *
 * A `--ext` extension starts on the first time a build carries it; a built-in
 * starts off, because its tools reach files, a shell or a sandbox and that is
 * the user's call.
 *
 * Where the switch lives is the runtime's business — a Durable Object's SQLite,
 * the Node server's SQLite file, a Firestore collection, or a Map for a
 * memory-only run — so this module talks to `ExtensionStore`. A row is
 * `{ name, enabled, config }`: the extension's code, tools and hooks come from
 * the build, while its settings are the owner's, filled in at run time — so a
 * snapshot carries both the switches and the settings, and `move` brings them
 * along with everything else (`src/agent/ownership.ts`).
 *
 * Turning a switch installs or uninstalls the extension in the same `Registry`
 * the MCP servers use, so the model's tool list changes without a restart.
 * `GET /extensions` answers both kinds — the bundled packages here and the
 * remote MCP servers in `mcp.ts` — as one list, which is what the UI draws.
 *
 * An `ownagent` extension may also ask its owner for settings (`config`),
 * read them on the object each hook is handed — `api.config` in a tool,
 * `input.config` in a section, `ctx.config` in `fetch` — and bring its own HTTP
 * routes (`fetch`, answered under `/ext/<name>`); the agent its tools and
 * sections see also carries the origin it answers on (`url`), which the agent
 * itself records and this module only reads (`PackageExtensions` is handed a
 * reader of it). A plain pi-durable `Extension` brings none of these and works
 * as it always did.
 */
import type { Context } from "@earendil-works/chord/context";
import type {
	Agent,
	Extension as PiExtension,
	PromptInput as PiPromptInput,
	PromptSection as PiPromptSection,
	Registry,
	ToolExecutionApi,
	ToolRegistration
} from "@earendil-works/pi-durable";
import type { McpServerState, McpState } from "./mcp.ts";

/**
 * One setting a package extension asks its owner for, shown as an input in the
 * Extensions drawer. The extension reads the saved value as `config[key]`.
 */
export interface ExtensionConfigField {
	/** The key the value is stored and read under. */
	readonly key: string;
	/** What the drawer calls it; the key when the extension names nothing. */
	readonly label?: string;
	/**
	 * A password-like value (an API key, a webhook secret). The agent keeps it and
	 * hands it to the extension, but never sends it back to the drawer — only
	 * whether one is saved.
	 */
	readonly secret?: boolean;
	/** A hint for an empty input. */
	readonly placeholder?: string;
}

/**
 * A conversation's agent as an `ownagent` extension sees it: pi-durable's
 * `Agent`, and where the agent is.
 *
 * The tool parameter is left open (`ToolRegistration<any>`) so a plain
 * pi-durable extension typed for its own tool parameters (pi-durable's
 * `Extension<ToolRegistration<Schema<…>>>`, as the built-ins are) still fits
 * `Extension`: its section gets a `PromptInput` whose extra `config` a
 * pi-durable `PromptInput` does not have, so the parameter has to fit the other
 * way too.
 */
export interface AgentSnapshot extends Agent<ToolRegistration<any>> {
	/**
	 * The origin the agent answered a request on — `https://assist.example.com`,
	 * no trailing slash — as the last request past the token gate showed it: the
	 * request's own origin, or the `X-Forwarded-Proto`/`X-Forwarded-Host` a
	 * reverse proxy put in front of it (`requestOrigin()` in `routes.ts`).
	 *
	 * Only such a request names it: an unauthenticated one and an extension's own
	 * `/ext/<name>` route — open to a webhook sender that cannot carry the token —
	 * answer as they always did and leave the address alone, so the address is the
	 * owner's and not a stranger's.
	 *
	 * Absent until such a request has arrived — a start-up install knows no
	 * address yet — and the box's own `localhost` never takes the place of a
	 * public address a real caller showed.
	 *
	 * The agent owns it: `Agent.observeUrl()` records it, and the wrapper reads it
	 * when a tool or a section is called, so `url` is the address in force at
	 * that moment.
	 *
	 * It is what an extension cannot know at build time but needs to say: the
	 * webhook URL it registers with Slack, the link it puts in a message.
	 */
	readonly url?: string;
}

/** `ToolRegistration["execute"]`'s parameters, named here so the `api` one can be narrowed. */
type ToolExecute = ToolRegistration["execute"];
/** pi-durable `PromptSection`'s `render` parameters, named here so the `input` one can be narrowed. */
type SectionRender = PiPromptSection["render"];

/**
 * The `api` a tool's `execute()` is handed: pi-durable's `ToolExecutionApi`,
 * whose `config` is the extension's saved settings and whose `agent(context)`
 * answers with an `AgentSnapshot` — the agent, and where it is.
 */
export interface ToolApi extends ToolExecutionApi {
	/**
	 * The extension's saved settings, secrets included, read from the store at
	 * the moment of the call (`{}` when the extension declares none).
	 */
	readonly config: Readonly<Record<string, string>>;
	agent(context: Context): Promise<AgentSnapshot>;
}

/**
 * A tool an `ownagent` extension brings: pi-durable's `ToolRegistration`, whose
 * `execute()` receives a `ToolApi` — the agent api with this extension's
 * saved settings as `api.config`.
 *
 * The settings are read from the extension store at the moment of the call, so
 * a tool sees a setting the owner saved a moment ago without the extension
 * being reinstalled, and never a stale copy. A plain pi-durable tool —
 * `defineTool()`'s, or a package's — is a `Tool` already (it simply does
 * not read `api.config`) and nothing about it changes.
 */
export type Tool = Omit<ToolRegistration, "execute"> & {
	execute(
		args: Parameters<ToolExecute>[0],
		api: ToolApi,
		context: Parameters<ToolExecute>[2]
	): ReturnType<ToolExecute>;
};

/**
 * The `input` a section's `render()` is handed: pi-durable's `PromptInput`,
 * whose `agent` is an `AgentSnapshot` — the agent, and where it is — and whose
 * `config` is the extension's saved settings.
 */
export type PromptInput = Omit<PiPromptInput, "agent"> & {
	readonly agent: AgentSnapshot;
	/**
	 * The extension's saved settings, secrets included, read from the store at
	 * the moment of the render (`{}` when the extension declares none).
	 */
	readonly config: Readonly<Record<string, string>>;
};

/**
 * A prompt section an `ownagent` extension brings: pi-durable's `PromptSection`,
 * whose `render()` receives a `PromptInput` — the agent, and where it is,
 * with the extension's saved settings as `input.config` — read at the moment of
 * the render, on the same terms as a `Tool`'s.
 */
export type PromptSection = Omit<PiPromptSection, "render"> & {
	render(
		input: PromptInput,
		context: Parameters<SectionRender>[1]
	): ReturnType<SectionRender>;
};

/** How `ctx.run()` ended: the thread's answer, or why there was none. */
export interface ExtensionRunResult {
	readonly threadId: string;
	readonly status: "done" | "unanswered";
	/** The answer's text; `""` for an unanswered run. */
	readonly text: string;
	/** pi's reason for an unanswered run, such as `model_error`. */
	readonly reason?: string;
	/** The model the turn ran on. */
	readonly model?: string;
}

/** What an extension's `fetch` gets for one request under `/ext/<name>`. */
export interface ExtensionHttpContext {
	/** The path after `/ext/<name>`: `""`, `"/webhook"`, `"/a/b"`. */
	readonly subpath: string;
	/** Put a message on a thread and wait for the answer. */
	run(input: { threadId: string; message: string; model?: string }): Promise<ExtensionRunResult>;
	/**
	 * Hand background work to the runtime: a Durable Object's `ctx.waitUntil`,
	 * or the Node server's log-the-error-and-keep-going.
	 */
	waitUntil(promise: Promise<unknown>): void;
	/**
	 * The extension's saved settings, secrets included, read from the store at
	 * the moment of the request (`{}` when the extension declares none).
	 */
	readonly config: Readonly<Record<string, string>>;
}

/**
 * A bundled extension as `ownagent` carries it: pi-durable's `Extension`, and —
 * all optional — the settings its owner fills in, which its tools, sections
 * and `fetch` receive on every call, and the HTTP routes under `/ext/<name>`. A
 * plain pi-durable `Extension` (such as `pi-durable-sprites`) is one of these
 * already, with none of them.
 */
export interface Extension extends PiExtension {
	/** The settings the Extensions drawer asks for. */
	readonly config?: readonly ExtensionConfigField[];
	/**
	 * This extension's tools, whose `execute()` receives an `api` whose
	 * `agent(context)` answers an `AgentSnapshot` (with `url`) and whose `config` is
	 * the saved settings. The agent wraps them as they are installed, so the
	 * settings are read from the store on every call — a tool never holds a
	 * stale setting.
	 */
	readonly tools?: readonly Tool[];
	/**
	 * This extension's prompt sections, whose `render()` receives an
	 * `PromptInput` (with `agent.url` and `config`), read fresh on every render.
	 */
	readonly sections?: readonly PromptSection[];
	/**
	 * Answer a request under `/ext/<name>`. The request arrives as it was sent
	 * (URL, headers and body untouched), because a webhook's signature is over
	 * exactly those bytes. Not behind `AUTH_TOKEN`: the handler verifies its own
	 * caller. The saved settings come as `context.config`, read fresh on every
	 * request.
	 */
	fetch?: (request: Request, context: ExtensionHttpContext) => Promise<Response> | Response;
}

/** One bundled extension, as `GET /extensions` reports it. */
export interface PackageExtensionInfo {
	readonly name: string;
	/** Whether its tools are installed right now. */
	readonly enabled: boolean;
	/** The tool names the extension declares, for the UI to list. */
	readonly tools: readonly string[];
	/** The settings the extension asks for; empty when it asks for none. */
	readonly configFields: readonly ExtensionConfigField[];
	/** The saved values of the settings that are not secret, by key. */
	readonly config: Readonly<Record<string, string>>;
	/** The secret settings that hold a value. The value itself stays in the agent. */
	readonly secrets: readonly string[];
	/**
	 * Whether the extension ships with `ownagent` (a pi-durable built-in such as
	 * `coding-tools`) rather than being named by `--ext`. A built-in starts off:
	 * its tools touch files, a shell or a sandbox, so they are the user's call.
	 */
	readonly builtin?: boolean;
	/** One line about what a built-in brings, for the drawer. */
	readonly description?: string;
	/**
	 * The `--ext` specifier this extension was bundled from — a package name or
	 * a path — when the build recorded one. It is what `ownagent ext` names the
	 * extension by on the command line, so the list the CLI keeps (the
	 * deployment's `PACKAGE_EXTENSIONS`) and the list the agent reports agree.
	 */
	readonly specifier?: string;
}

/**
 * An extension `ownagent` carries itself, in the runtime that can host it. Its
 * switch lives in the same table as a `--ext` extension's; only its first state
 * differs (off, not on).
 */
export interface BuiltinExtension {
	readonly extension: Extension;
	/** One line about the tools it brings, shown beside its name in the drawer. */
	readonly description?: string;
}

/** One extension this build can switch: a `--ext` one, or a built-in. */
interface SwitchableExtension {
	readonly extension: Extension;
	/** `--ext` extensions only: the specifier the build recorded. */
	readonly specifier: string;
	readonly builtin: boolean;
	readonly description?: string;
}

/** A bundled extension in the unified list. */
export interface PackageExtensionEntry extends PackageExtensionInfo {
	readonly kind: "package";
}

/** A remote MCP server in the unified list, carrying what its switchboard reports. */
export interface McpExtensionEntry {
	readonly kind: "mcp";
	readonly id: string;
	readonly name: string;
	readonly url: string;
	readonly enabled: boolean;
	readonly status: McpServerState["status"];
	readonly error?: string;
	readonly tools: readonly string[];
}

/** One row of the drawer: a package extension or an MCP server. */
export type ExtensionEntry = PackageExtensionEntry | McpExtensionEntry;

/** The whole drawer, as `GET /extensions` answers it. */
export interface ExtensionsState {
	readonly extensions: readonly ExtensionEntry[];
	/** Every tool name currently in the registry, of either kind. */
	readonly tools: readonly string[];
}

/** A value a `package_extensions` binding may carry. */
export type ExtensionSqlValue = string | number | null | ArrayBuffer;

/**
 * The SQL this switchboard runs, as both runtimes offer it: the Durable
 * Object's `SqlStorage` and the Node server's `node:sqlite` adapter.
 */
export interface ExtensionSql {
	exec<T extends Record<string, ExtensionSqlValue>>(
		query: string,
		...bindings: ExtensionSqlValue[]
	): { toArray(): T[] };
}

/** One `package_extensions` row: an extension's name and its switch. */
export interface ExtensionRow {
	[key: string]: ExtensionSqlValue;
	name: string;
	enabled: number;
	/** The extension's saved settings, as a JSON object of strings. */
	config: string;
	updated_at: number;
}

/**
 * Where the switches are kept. Both SQLite runtimes answer from one table, and
 * a Firestore deployment keeps one document per extension; the rows are read
 * and written asynchronously so all four fit behind this.
 */
export interface ExtensionStore {
	/** Every row, by name. */
	list(): Promise<ExtensionRow[]>;
	get(name: string): Promise<ExtensionRow | undefined>;
	put(row: ExtensionRow): Promise<void>;
	delete(name: string): Promise<void>;
}

/** A row's saved settings as the keys and values an extension reads. */
export function parseExtensionConfig(text: unknown): Record<string, string> {
	if (typeof text !== "string" || text.trim() === "") return {};
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
		const config: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "string") config[key] = value;
		}
		return config;
	} catch {
		return {};
	}
}

/** A row's saved settings as the JSON text the column keeps. */
export function extensionConfigText(config: Readonly<Record<string, string>> | undefined): string {
	return JSON.stringify(config ?? {});
}

/**
 * A row's saved settings as the extension's own code reads them: the fields it
 * declares, an unsaved one empty, and no key it does not declare. This is the
 * value a tool, a section and `fetch` read as `config`.
 */
function declaredConfig(
	extension: Extension,
	stored: Readonly<Record<string, string>>
): Record<string, string> {
	const config: Record<string, string> = {};
	for (const field of extension.config ?? []) config[field.key] = stored[field.key] ?? "";
	return config;
}

/**
 * The hosts a caller on the box itself uses. They are how a health check or a
 * `curl` reaches the agent, never the address callers elsewhere use.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * Whether `origin` names the machine the agent runs on rather than an address
 * reached from outside it. Only the loopback and unspecified addresses count: a
 * LAN address (`http://192.168.0.10:8787`) is an address someone really called
 * the agent on, even when it is not the public one.
 *
 * `Agent.observeUrl()` asks this before it lets an address replace the one it
 * already recorded.
 */
export function isLocalOrigin(origin: string): boolean {
	let host: string;
	try {
		host = new URL(origin).hostname.toLowerCase();
	} catch {
		return false;
	}
	return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
}

/**
 * `ExtensionStore` over the `package_extensions` table both SQLite runtimes have.
 *
 * The table was `(name, enabled, updated_at)` before the settings arrived, and a
 * deployed agent keeps that table — pi-durable's old storage format does not
 * change under it — so the `config` column is added to an existing table here
 * (`ALTER TABLE ... ADD COLUMN` with a default), and every row read fills a
 * missing value in rather than handing out `undefined`.
 */
export class SqlExtensionStore implements ExtensionStore {
	private readonly sql: ExtensionSql;

	constructor(sql: ExtensionSql) {
		this.sql = sql;
		this.sql.exec(
			"CREATE TABLE IF NOT EXISTS package_extensions (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL, config TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL)"
		);
		this.addConfigColumn();
	}

	/** Give a table created before the settings a `config` column. */
	private addConfigColumn(): void {
		const columns = this.sql.exec<{ name: string }>("PRAGMA table_info(package_extensions)").toArray();
		if (columns.some((column) => column.name === "config")) return;
		this.sql.exec("ALTER TABLE package_extensions ADD COLUMN config TEXT NOT NULL DEFAULT '{}'");
	}

	private rowOf(row: ExtensionRow): ExtensionRow {
		const config = typeof row.config === "string" ? row.config : extensionConfigText(undefined);
		return { ...row, config };
	}

	async list(): Promise<ExtensionRow[]> {
		return this.sql
			.exec<ExtensionRow>("SELECT * FROM package_extensions ORDER BY name")
			.toArray()
			.map((row) => this.rowOf(row));
	}

	async get(name: string): Promise<ExtensionRow | undefined> {
		const row = this.sql.exec<ExtensionRow>("SELECT * FROM package_extensions WHERE name = ?", name).toArray()[0];
		return row === undefined ? undefined : this.rowOf(row);
	}

	async put(row: ExtensionRow): Promise<void> {
		this.sql.exec(
			"INSERT INTO package_extensions (name, enabled, config, updated_at) VALUES (?, ?, ?, ?)\n" +
				"ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, config = excluded.config, updated_at = excluded.updated_at",
			row.name,
			row.enabled,
			extensionConfigText(parseExtensionConfig(row.config)),
			row.updated_at
		);
	}

	async delete(name: string): Promise<void> {
		this.sql.exec("DELETE FROM package_extensions WHERE name = ?", name);
	}
}

/** `ExtensionStore` for a memory-only run (`npm run dev`): the switches die with the process. */
export class MemoryExtensionStore implements ExtensionStore {
	private readonly rows = new Map<string, ExtensionRow>();

	async list(): Promise<ExtensionRow[]> {
		return [...this.rows.values()].sort((left, right) => left.name.localeCompare(right.name));
	}

	async get(name: string): Promise<ExtensionRow | undefined> {
		return this.rows.get(name);
	}

	async put(row: ExtensionRow): Promise<void> {
		this.rows.set(row.name, { ...row, config: extensionConfigText(parseExtensionConfig(row.config)) });
	}

	async delete(name: string): Promise<void> {
		this.rows.delete(name);
	}
}

/** The tool names an extension declares, for the UI. */
function toolNames(extension: Extension): string[] {
	// `pi.*` tools are pi's own machinery (`codemode` calls its model helpers
	// that way): they are not offered to the model as tools of their own, so the
	// drawer does not list them.
	return (extension.tools ?? []).map((tool) => tool.name).filter((name) => !name.startsWith("pi."));
}

/** The bundled extensions and the switches and settings that belong to them. */
export class PackageExtensions {
	/** Every extension this build offers, `--ext` ones first, each name once. */
	private readonly entries: readonly SwitchableExtension[];
	private readonly store: ExtensionStore;
	private readonly registry: Registry;
	/**
	 * The origin the agent last answered a request on, read at each call: the
	 * agent owns the address (`Agent.observeUrl`) and this is how it reaches a
	 * tool or a section. `() => undefined` for a build nothing tells.
	 */
	private readonly agentUrl: () => string | undefined;

	constructor(input: {
		readonly bundled: readonly Extension[];
		/** The runtime's own extensions (pi-durable built-ins); a name `--ext` already carries is skipped. */
		readonly builtins?: readonly BuiltinExtension[];
		readonly store: ExtensionStore;
		readonly registry: Registry;
		/**
		 * Where the agent is, read when a tool or a section is called rather than
		 * when it is installed: the agent records the origin of each request it
		 * answers, so the reader is the agent's own field. Left out, there is no
		 * address (`url` stays absent).
		 */
		readonly agentUrl?: () => string | undefined;
	}) {
		const specifiers = bundledExtensionSpecs();
		const entries: SwitchableExtension[] = input.bundled.map((extension, index) => ({
			extension,
			specifier: specifiers[index] ?? "",
			builtin: false
		}));
		for (const item of input.builtins ?? []) {
			if (entries.some((entry) => entry.extension.name === item.extension.name)) continue;
			const entry: SwitchableExtension = { extension: item.extension, specifier: "", builtin: true };
			entries.push(item.description === undefined ? entry : { ...entry, description: item.description });
		}
		this.entries = entries;
		this.store = input.store;
		this.registry = input.registry;
		this.agentUrl = input.agentUrl ?? (() => undefined);
	}

	/** The bundled extension with this name, when the build carries one. */
	find(name: string): Extension | undefined {
		return this.entries.find((entry) => entry.extension.name === name)?.extension;
	}

	/**
	 * What one call of an extension's tool, section or `fetch` is handed as its
	 * `config`: the settings as the store holds them now (`{}` when the
	 * extension declares none).
	 *
	 * The row is read on every call rather than cached (`mcp.ts` reads its servers
	 * the same way), so a setting the owner saves a moment ago is the one the next
	 * call runs on — no hook to re-trigger, and no copy that can drift from the
	 * database. An extension that declares no setting has nothing to read, and its
	 * calls cost no lookup.
	 */
	private async extensionConfig(extension: Extension): Promise<Readonly<Record<string, string>>> {
		if ((extension.config ?? []).length === 0) return {};
		const row = await this.store.get(extension.name);
		return declaredConfig(extension, parseExtensionConfig(row?.config));
	}

	/**
	 * The extension as the registry gets it: its tools and sections wrapped, so
	 * each call is handed this extension's saved settings and an `AgentSnapshot` that
	 * carries where the agent is.
	 *
	 * Only the extension that is installed is wrapped — `find()`, `state()` and
	 * `extensionResponse()` keep the object the build carries — because the
	 * wrapper is where the settings come from. It wraps every listed tool and
	 * section and hands each the extension's `config`; a plain pi-durable one
	 * (three-parameter `execute`, two-parameter `render`) simply ignores it.
	 */
	private wrap(extension: Extension): Extension {
		const tools = extension.tools;
		const sections = extension.sections;
		if (tools === undefined && sections === undefined) return extension;
		return {
			...extension,
			...(tools === undefined ? {} : { tools: tools.map((tool) => this.wrapTool(extension, tool)) }),
			...(sections === undefined
				? {}
				: { sections: sections.map((section) => this.wrapSection(extension, section)) })
		};
	}

	/** A tool that reads the settings and the address when it is called, not when it was installed. */
	private wrapTool(extension: Extension, tool: Tool): Tool {
		const execute = tool.execute;
		return {
			...tool,
			execute: async (args, api, context) => {
				const wrappedApi: ToolApi = {
					...api,
					config: await this.extensionConfig(extension),
					agent: async (ctx) => {
						// Read at call time: the address a request showed a moment ago is
						// the one this call runs with.
						const url = this.agentUrl();
						return {
							...(await api.agent(ctx)),
							...(url === undefined ? {} : { url })
						};
					}
				};
				return execute(args, wrappedApi, context);
			}
		};
	}

	/** A section that reads the settings and the address when it is rendered, on the same terms. */
	private wrapSection(extension: Extension, section: PromptSection): PromptSection {
		const render = section.render;
		return {
			...section,
			render: async (input, context) => {
				const url = this.agentUrl();
				return render(
					{
						...input,
						agent: { ...input.agent, ...(url === undefined ? {} : { url }) },
						config: await this.extensionConfig(extension)
					},
					context
				);
			}
		};
	}

	/** Whether one extension's tools are installed right now (a new one starts on, a built-in off). */
	async enabled(name: string): Promise<boolean> {
		const entry = this.entries.find((candidate) => candidate.extension.name === name);
		if (entry === undefined) return false;
		const row = await this.store.get(name);
		return row === undefined ? !entry.builtin : row.enabled !== 0;
	}

	/**
	 * Install every extension left on, before the first request is served. A
	 * `--ext` extension with no row yet is new in this build, so it starts on and
	 * gets its row here; a built-in starts off and keeps a row only once someone
	 * switches it on. One switched off stays off across restarts.
	 *
	 * An extension that ends up installed goes in wrapped, so its tools and
	 * sections read the saved settings (and the address, once a request has shown
	 * one) when they are called. That is also where a moved agent's settings
	 * arrive — `/_import` writes the rows and the runtime calls this after it.
	 */
	async restore(): Promise<void> {
		const rows = new Map((await this.store.list()).map((row) => [row.name, row]));
		for (const entry of this.entries) {
			const name = entry.extension.name;
			const row = rows.get(name);
			if (row === undefined) {
				if (entry.builtin) {
					this.registry.uninstall(entry.extension);
					continue;
				}
				await this.store.put({ name, enabled: 1, config: extensionConfigText(undefined), updated_at: Date.now() });
				this.registry.install(this.wrap(entry.extension));
				continue;
			}
			if (row.enabled === 1) {
				this.registry.install(this.wrap(entry.extension));
			} else this.registry.uninstall(entry.extension);
		}
	}

	/** Every bundled extension, whether it is on, and its settings (never a secret's value). */
	async state(): Promise<PackageExtensionInfo[]> {
		const rows = new Map((await this.store.list()).map((row) => [row.name, row]));
		return this.entries.map((entry) => {
			const extension = entry.extension;
			const row = rows.get(extension.name);
			const stored = parseExtensionConfig(row?.config);
			const fields = extension.config ?? [];
			const config: Record<string, string> = {};
			const secrets: string[] = [];
			for (const field of fields) {
				const value = stored[field.key] ?? "";
				if (field.secret) {
					if (value !== "") secrets.push(field.key);
					continue;
				}
				config[field.key] = value;
			}
			const info: PackageExtensionInfo = {
				name: extension.name,
				// A `--ext` extension new in this build has no row: it is on until switched off.
				// A built-in has no row until someone switches it on: it is off.
				enabled: row === undefined ? !entry.builtin : row.enabled !== 0,
				tools: toolNames(extension),
				configFields: fields,
				config,
				secrets
			};
			const withBuiltin: PackageExtensionInfo = entry.builtin ? { ...info, builtin: true } : info;
			const withDescription =
				entry.description === undefined ? withBuiltin : { ...withBuiltin, description: entry.description };
			return entry.specifier === "" ? withDescription : { ...withDescription, specifier: entry.specifier };
		});
	}

	/** One extension's saved settings, secrets included, for its own code to read. */
	async config(name: string): Promise<Record<string, string>> {
		const extension = this.require(name);
		return declaredConfig(extension, parseExtensionConfig((await this.store.get(name))?.config));
	}

	/**
	 * Save the settings the owner filled in. Only the keys the extension declares
	 * are accepted; a key left out of `patch` keeps its saved value, so a form
	 * that shows a secret as empty does not clear it by being saved.
	 *
	 * Nothing is handed over here: a tool or section reads the settings when it is
	 * called, so a save is the row and nothing more, and the next call of an
	 * installed tool runs on the new value without a reinstall in between. An
	 * extension that is off reads them when it is switched back on.
	 */
	async setConfig(name: string, patch: Readonly<Record<string, string>>): Promise<PackageExtensionInfo[]> {
		const extension = this.require(name);
		const declared = new Set((extension.config ?? []).map((field) => field.key));
		for (const key of Object.keys(patch)) {
			if (!declared.has(key)) {
				throw new Error(`Package extension ${JSON.stringify(name)} declares no setting ${JSON.stringify(key)}.`);
			}
		}
		const row = await this.store.get(name);
		const enabled = row?.enabled ?? 1;
		const stored = parseExtensionConfig(row?.config);
		for (const field of extension.config ?? []) {
			if (Object.prototype.hasOwnProperty.call(patch, field.key)) stored[field.key] = patch[field.key] ?? "";
			else if (stored[field.key] === undefined) stored[field.key] = "";
		}
		await this.store.put({ name, enabled, config: extensionConfigText(stored), updated_at: Date.now() });
		return this.state();
	}

	/**
	 * Switch one extension on or off, keeping the choice for the next start.
	 *
	 * Switching on installs the extension with its tools and sections wrapped, so
	 * each of their calls is handed the saved settings and the address — read at
	 * that moment, never a copy taken here.
	 */
	async toggle(name: string, enabled: boolean): Promise<PackageExtensionInfo[]> {
		const extension = this.require(name);
		const row = await this.store.get(name);
		const stored = parseExtensionConfig(row?.config);
		await this.store.put({
			name,
			enabled: enabled ? 1 : 0,
			config: extensionConfigText(stored),
			updated_at: Date.now()
		});
		if (enabled) {
			this.registry.install(this.wrap(extension));
		} else this.registry.uninstall(extension);
		return this.state();
	}

	private require(name: string): Extension {
		const extension = this.find(name);
		if (extension === undefined) throw new Error(`Unknown package extension ${JSON.stringify(name)}.`);
		return extension;
	}
}

/**
 * The extension a path names and the part after its name: `/ext/<name>`,
 * `/ext/<name>/webhook`, … — `undefined` for anything else. Both runtimes read
 * a request's path with this, so `/ext` means the same on the Worker as on Node.
 */
export function extensionPath(pathname: string): { name: string; subpath: string } | undefined {
	const PREFIX = "/ext/";
	if (!pathname.startsWith(PREFIX)) return undefined;
	const rest = pathname.slice(PREFIX.length);
	const cut = rest.indexOf("/");
	const rawName = cut === -1 ? rest : rest.slice(0, cut);
	if (rawName === "") return undefined;
	let name: string;
	try {
		name = decodeURIComponent(rawName);
	} catch {
		return undefined;
	}
	return { name, subpath: cut === -1 ? "" : rest.slice(cut) };
}

/** What `extensionResponse()` needs from the agent behind an extension's `fetch`. */
export interface ExtensionHttpHooks {
	/** `ctx.run`: a message on a thread, and its answer. */
	readonly run: (input: { threadId: string; message: string; model?: string }) => Promise<ExtensionRunResult>;
	/** `ctx.waitUntil`: background work the runtime keeps alive. */
	readonly waitUntil: (promise: Promise<unknown>) => void;
}

/**
 * Answer one request under `/ext/<name>` with that extension's own `fetch`.
 *
 * This is deliberately outside `AUTH_TOKEN` (see `routes.ts`): a webhook's
 * signature is over the request the sender made, and the sender cannot carry
 * the owner's token. So the refusals here are only about this extension — an
 * unknown name, a switched-off extension, one that declares no `fetch` — and
 * never about the agent's other routes.
 */
export async function extensionResponse(
	extensions: PackageExtensions,
	name: string,
	request: Request,
	subpath: string,
	hooks: ExtensionHttpHooks
): Promise<Response> {
	const extension = extensions.find(name);
	if (extension === undefined) {
		return Response.json({ error: `no package extension ${JSON.stringify(name)}` }, { status: 404 });
	}
	if (!(await extensions.enabled(name))) {
		return Response.json({ error: `package extension ${JSON.stringify(name)} is turned off` }, { status: 503 });
	}
	const handle = extension.fetch;
	if (handle === undefined) {
		return Response.json(
			{ error: `package extension ${JSON.stringify(name)} serves no HTTP routes` },
			{ status: 404 }
		);
	}
	const config = await extensions.config(name);
	try {
		const answer = await handle(
			request,
			{ subpath, run: hooks.run, waitUntil: hooks.waitUntil, config }
		);
		if (answer instanceof Response) return answer;
		return Response.json({ error: "the extension's fetch returned no Response" }, { status: 500 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 }
		);
	}
}

/**
 * The key a generated `--ext` entry uses to hand its extensions to the runtime.
 * The entry and the runtime are two bundles that share no module instance, so
 * the list travels on `globalThis` rather than through an import.
 */
const BUNDLED_KEY = "__ownagentExtensions";

/** The entry's second list: the specifier each bundled module was named by, in the same order. */
const SPECS_KEY = "__ownagentExtensionSpecs";

/** An extension module's namespace, or the extension itself, as a bundle entry writes it. */
function extensionOf(value: unknown): Extension | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const namespace = value as { name?: unknown; default?: unknown; extension?: unknown };
	if (typeof namespace.name === "string" && namespace.name !== "") return namespace as unknown as Extension;
	for (const candidate of [namespace.default, namespace.extension]) {
		if (typeof candidate === "object" && candidate !== null) {
			const named = (candidate as { name?: unknown }).name;
			if (typeof named === "string" && named !== "") return candidate as Extension;
		}
	}
	return undefined;
}

/**
 * The extensions this deployment was built with: what a generated `--ext` entry
 * put on `globalThis` before the runtime started. A bundle without `--ext` finds
 * nothing and carries none.
 */
export function bundledExtensions(): readonly Extension[] {
	const bundled = (globalThis as Record<string, unknown>)[BUNDLED_KEY];
	if (!Array.isArray(bundled)) return [];
	const extensions: Extension[] = [];
	for (const [index, value] of bundled.entries()) {
		const extension = extensionOf(value);
		if (extension === undefined) {
			throw new Error(`--ext: bundled module #${index + 1} exports no Extension (give it a "default" or "extension" export with a name).`);
		}
		extensions.push(extension);
	}
	return extensions;
}

/** Hand extensions to `bundledExtensions()`; the generated entry does this, and so does a test. */
export function setBundledExtensions(extensions: readonly Extension[], specifiers: readonly string[] = []): void {
	(globalThis as Record<string, unknown>)[BUNDLED_KEY] = extensions;
	(globalThis as Record<string, unknown>)[SPECS_KEY] = [...specifiers];
}

/**
 * The `--ext` specifier each bundled extension came from, in the order
 * `bundledExtensions()` returns them. A build without `--ext`, or one that did
 * not record them, answers `[]`.
 */
export function bundledExtensionSpecs(): readonly string[] {
	const specs = (globalThis as Record<string, unknown>)[SPECS_KEY];
	if (!Array.isArray(specs)) return [];
	return specs.map((spec) => (typeof spec === "string" ? spec : ""));
}

/** The two kinds as one list, which is what `GET /extensions` and the drawer show. */
export function extensionsState(packages: readonly PackageExtensionInfo[], mcp: McpState): ExtensionsState {
	return {
		extensions: [
			...packages.map((extension): PackageExtensionEntry => {
				const entry: PackageExtensionEntry = {
					kind: "package",
					name: extension.name,
					enabled: extension.enabled,
					tools: extension.tools,
					configFields: extension.configFields,
					config: extension.config,
					secrets: extension.secrets
				};
				const withSpecifier =
					extension.specifier === undefined ? entry : { ...entry, specifier: extension.specifier };
				const withBuiltin = extension.builtin === true ? { ...withSpecifier, builtin: true } : withSpecifier;
				return extension.description === undefined
					? withBuiltin
					: { ...withBuiltin, description: extension.description };
			}),
			...mcp.servers.map((server): McpExtensionEntry => {
				const entry: McpExtensionEntry = {
					kind: "mcp",
					id: server.id,
					name: server.name,
					url: server.url,
					enabled: server.enabled,
					status: server.status,
					tools: server.tools
				};
				return server.error === undefined ? entry : { ...entry, error: server.error };
			})
		],
		tools: mcp.tools
	};
}
