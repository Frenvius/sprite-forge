import type { ThingType, AssetData } from './types';
import type { CompileResult, CompileRequest, ServerSaveResult } from '../registry';

import { invoke } from '@tauri-apps/api/core';

import { log } from '~/lib/log';
import { decodeOtb, encodeOtb } from './otbCodec';
import { profileFitsOtb, deduceProfileId } from './otbVersion';

export const SERVER_ITEM_TYPE = {
	None: 0,
	Ground: 1,
	Fluid: 12,
	Splash: 11,
	Container: 2,
	Deprecated: 14
} as const;

export const TILE_STACK_ORDER = {
	Top: 3,
	None: 0,
	Border: 1,
	Bottom: 2
} as const;

export interface XmlAttr {
	key: string;
	value: string;
	tag?: boolean;
	hasValue?: boolean;
	children?: XmlAttr[];
	extra?: [string, string][];
}

export interface ServerItem {
	type: number;
	name: string;
	tradeAs: number;

	plural?: string;
	serverId: number;
	clientId: number;
	movable: boolean;
	nameXml?: string;
	article?: string;
	multiUse: boolean;
	readable: boolean;
	hangable: boolean;
	hookEast: boolean;
	forceUse: boolean;
	stackable: boolean;
	rotatable: boolean;
	hookSouth: boolean;
	lightLevel: number;
	lightColor: number;
	stackOrder: number;
	extraFlags: number;
	unpassable: boolean;
	pickupable: boolean;
	ignoreLook: boolean;
	fullGround: boolean;
	groundSpeed: number;
	canNotDecay: boolean;
	isAnimation: boolean;
	minimapColor: number;

	maxReadChars: number;
	spriteHash: number[];
	hasElevation: boolean;
	blockMissiles: boolean;
	hasStackOrder: boolean;
	clientCharges: boolean;
	blockPathfinder: boolean;
	floorChangeDown: boolean;
	floorChangeEast: boolean;
	floorChangeWest: boolean;
	floorChangeNorth: boolean;

	floorChangeSouth: boolean;
	maxReadWriteChars: number;
	xmlAttributes?: XmlAttr[];
	extraAttributes: number[];
	allowDistanceRead: boolean;
}

export interface OtbFileContents {
	meta: OtbMeta;
	items: ServerItem[];
}

export interface OtbMeta {
	header: Uint8Array;
	buildNumber: number;
	majorVersion: number;
	minorVersion: number;
}

export interface ServerItemData {
	meta: OtbMeta;
	xmlRaw?: string;
	otbPath?: string;
	xmlPath?: string;
	profileId: string;
	xmlExisted: boolean;
	xmlUnreadable?: boolean;
	items: Map<number, ServerItem>;
	byClientId: Map<number, number[]>;
	xmlOrphans?: Map<number, ItemsXmlEntry>;
	xmlOriginal?: Map<number, ItemsXmlEntry>;
}

const XML_ONLY_PROFILE_ID = 'canary';
const PROFILE_IDS = [XML_ONLY_PROFILE_ID, 'tfs0.3.6', 'tfs0.4', 'tfs0.5', 'tfs1.0', 'tfs1.1', 'tfs1.2', 'tfs1.4', 'tfs1.6'];
const PROFILE_MARKER = /<!--\s*sprite-forge:\s*profile=([\w.]+)\s*-->/;

export const usesClientIds = ({ otbPath }: ServerItemData): boolean => !otbPath;

const detectedProfileId = ({ meta, otbPath }: Pick<ServerItemData, 'meta' | 'otbPath'>): string =>
	otbPath ? deduceProfileId(meta.minorVersion) : XML_ONLY_PROFILE_ID;

function profileCacheKey(otbPath: string): string {
	return `sprite-forge-otb-profile:${otbPath}`;
}

export function loadCachedProfile(otbPath: string): null | string {
	try {
		if (typeof window === 'undefined') return null;
		const v = localStorage.getItem(profileCacheKey(otbPath));
		return v && PROFILE_IDS.includes(v) ? v : null;
	} catch {
		return null;
	}
}

export function saveCachedProfile(otbPath: string, profileId: string): void {
	try {
		if (typeof window !== 'undefined') localStorage.setItem(profileCacheKey(otbPath), profileId);
	} catch {
		void 0;
	}
}

interface ItemsXmlEntry {
	plural?: string;
	nameXml?: string;
	article?: string;
	attributes: XmlAttr[];
}

const readOtb = async (path: string): Promise<OtbFileContents> => {
	const response = await invoke<Uint8Array | ArrayBuffer>('read_otb_bin', { path });
	return decodeOtb(response instanceof Uint8Array ? response : new Uint8Array(response));
};

const writeOtb = async (path: string, meta: OtbMeta, items: ServerItem[]): Promise<void> => {
	const sorted = [...items].sort((a, b) => a.serverId - b.serverId);
	await invoke('write_otb_bin', encodeOtb(path, meta.header, sorted));
};

function parseAttributeElements(parent: Element): XmlAttr[] {
	const out: XmlAttr[] = [];
	for (const child of Array.from(parent.children)) {
		if (child.tagName !== 'attribute') continue;
		const key = child.getAttribute('key') ?? '';
		const value = child.getAttribute('value') ?? '';
		const attr: XmlAttr = { key, value };
		if (!child.hasAttribute('value')) attr.hasValue = false;
		const extra: [string, string][] = [];
		for (const a of Array.from(child.attributes)) {
			if (a.name === 'key' || a.name === 'value') continue;
			extra.push([a.name, a.value]);
		}
		if (extra.length > 0) attr.extra = extra;
		const nested = parseAttributeElements(child);
		if (nested.length > 0) attr.children = nested;
		out.push(attr);
	}
	return out;
}

const RESERVED_TAG_ATTRS = new Set(['id', 'fromid', 'toid', 'name', 'article', 'plural']);

export function parseItemsXml(text: string): Map<number, ItemsXmlEntry> {
	const result = new Map<number, ItemsXmlEntry>();
	const doc = new DOMParser().parseFromString(text, 'application/xml');
	if (doc.querySelector('parsererror')) {
		throw new Error('items.xml is not valid XML');
	}

	const buildEntry = (el: Element): ItemsXmlEntry => {
		const tagAttrs: XmlAttr[] = [];
		for (const attr of Array.from(el.attributes)) {
			if (RESERVED_TAG_ATTRS.has(attr.name)) continue;
			tagAttrs.push({ tag: true, key: attr.name, value: attr.value });
		}
		return {
			nameXml: el.getAttribute('name') ?? undefined,
			plural: el.getAttribute('plural') ?? undefined,
			article: el.getAttribute('article') ?? undefined,
			attributes: [...tagAttrs, ...parseAttributeElements(el)]
		};
	};

	for (const el of Array.from(doc.querySelectorAll('items > item, item'))) {
		const idAttr = el.getAttribute('id');
		const fromId = el.getAttribute('fromid');
		const toId = el.getAttribute('toid');

		if (idAttr != null) {
			const id = parseInt(idAttr, 10);
			if (!Number.isNaN(id)) result.set(id, buildEntry(el));
		} else if (fromId != null && toId != null) {
			const from = parseInt(fromId, 10);
			const to = parseInt(toId, 10);
			if (!Number.isNaN(from) && !Number.isNaN(to) && to - from < 100000) {
				for (let id = from; id <= to; id++) result.set(id, buildEntry(el));
			}
		}
	}

	return result;
}

export const applyXmlEntry = (item: ServerItem, entry: undefined | ItemsXmlEntry): void => {
	item.nameXml = entry?.nameXml;
	item.article = entry?.article;
	item.plural = entry?.plural;
	item.xmlAttributes = entry?.attributes.length ? entry.attributes : undefined;
};

const linkByClientId = (items: Iterable<ServerItem>): Map<number, number[]> => {
	const byClientId = new Map<number, number[]>();
	for (const { clientId, serverId } of items) {
		const linked = byClientId.get(clientId);
		if (linked) linked.push(serverId);
		else byClientId.set(clientId, [serverId]);
	}
	return byClientId;
};

const entriesWithoutItem = (xml: Map<number, ItemsXmlEntry>, items: Map<number, ServerItem>): Map<number, ItemsXmlEntry> =>
	new Map([...xml].filter(([id]) => !items.has(id)));

function deriveXmlPath(otbPath: string): string {
	const sep = otbPath.includes('\\') ? '\\' : '/';
	const dir = otbPath.slice(0, otbPath.lastIndexOf(sep) + 1);
	return `${dir}items.xml`;
}

const fileExists = async (path: string): Promise<boolean> => {
	const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
	const [exists] = await invoke<boolean[]>('check_files_exist', { path: path.slice(0, split), filenames: [path.slice(split)] });
	return exists ?? false;
};

const locateItemsXml = async (otbPath: string, xmlPath?: string): Promise<{ path: string; exists: boolean }> => {
	const sibling = deriveXmlPath(otbPath);
	if (xmlPath && (await fileExists(xmlPath).catch(() => false))) return { exists: true, path: xmlPath };
	return { path: sibling, exists: await fileExists(sibling).catch(() => false) };
};

const readItemsXml = async (path: string): Promise<{ raw: string; entries: Map<number, ItemsXmlEntry> }> => {
	const raw = await invoke<string>('read_file_text', { path });
	return { raw, entries: parseItemsXml(raw) };
};

export async function loadServerItems(otbPath: string, requestedXmlPath?: string): Promise<ServerItemData> {
	const { meta, items: otbItems } = await readOtb(otbPath);
	const items = new Map(otbItems.map((item) => [item.serverId, item]));
	const { path: xmlPath, exists: xmlExisted } = await locateItemsXml(otbPath, requestedXmlPath);

	let xml: null | Awaited<ReturnType<typeof readItemsXml>> = null;
	let xmlUnreadable = false;
	if (xmlExisted) {
		try {
			xml = await readItemsXml(xmlPath);
		} catch (err) {
			log.error('Failed to read items.xml, it is left untouched on save', err);
			xmlUnreadable = true;
		}
	}
	if (xml) for (const item of items.values()) applyXmlEntry(item, xml.entries.get(item.serverId));

	const marker = xml?.raw.match(PROFILE_MARKER)?.[1];
	const markedProfile = marker && PROFILE_IDS.includes(marker) && profileFitsOtb(marker, meta.minorVersion) ? marker : null;

	return {
		meta,
		items,
		otbPath,
		xmlPath,
		xmlExisted,
		xmlUnreadable,
		xmlRaw: xml?.raw,
		xmlOriginal: xml?.entries,
		byClientId: linkByClientId(items.values()),
		xmlOrphans: xml ? entriesWithoutItem(xml.entries, items) : undefined,
		profileId: loadCachedProfile(otbPath) ?? markedProfile ?? deduceProfileId(meta.minorVersion)
	};
}

const loadXmlServerItems = async (xmlPath: string, clientIds: Iterable<number>): Promise<ServerItemData> => {
	const { raw, entries } = await readItemsXml(xmlPath);
	const items = new Map(Array.from(clientIds, (id) => [id, createServerItem(id, id)]));
	for (const [id, item] of items) applyXmlEntry(item, entries.get(id));
	const marker = raw.match(PROFILE_MARKER)?.[1];

	return {
		items,
		xmlPath,
		xmlRaw: raw,
		xmlExisted: true,
		xmlOriginal: entries,
		byClientId: linkByClientId(items.values()),
		xmlOrphans: entriesWithoutItem(entries, items),
		meta: { buildNumber: 0, majorVersion: 0, minorVersion: 0, header: new Uint8Array(0) },
		profileId: loadCachedProfile(xmlPath) ?? (marker && PROFILE_IDS.includes(marker) ? marker : XML_ONLY_PROFILE_ID)
	};
};

export const openServerItems = async (
	paths?: { otbPath?: string; xmlPath?: string },
	clientIds?: Iterable<number>
): Promise<undefined | ServerItemData> => {
	try {
		if (paths?.otbPath) return await loadServerItems(paths.otbPath, paths.xmlPath);
		if (paths?.xmlPath && clientIds) return await loadXmlServerItems(paths.xmlPath, clientIds);
	} catch (err) {
		log.error('Failed to load the server items', err);
	}
	return undefined;
};

export function createServerItem(serverId: number, clientId: number): ServerItem {
	return {
		serverId,
		clientId,
		name: '',
		tradeAs: 0,
		lightLevel: 0,
		lightColor: 0,
		extraFlags: 0,
		movable: false,
		groundSpeed: 0,
		spriteHash: [],
		multiUse: false,
		readable: false,
		hangable: false,
		hookEast: false,
		forceUse: false,
		minimapColor: 0,
		maxReadChars: 0,
		stackable: false,
		rotatable: false,
		hookSouth: false,
		unpassable: false,
		pickupable: false,
		ignoreLook: false,
		fullGround: false,
		canNotDecay: false,
		isAnimation: false,
		hasElevation: false,
		extraAttributes: [],
		blockMissiles: false,
		hasStackOrder: false,
		clientCharges: false,
		maxReadWriteChars: 0,
		blockPathfinder: false,
		floorChangeDown: false,
		floorChangeEast: false,
		floorChangeWest: false,
		floorChangeNorth: false,
		floorChangeSouth: false,
		allowDistanceRead: false,
		type: SERVER_ITEM_TYPE.None,
		stackOrder: TILE_STACK_ORDER.None
	};
}

function thingType(thing: ThingType): number {
	if (thing.isGround) return SERVER_ITEM_TYPE.Ground;
	if (thing.isContainer) return SERVER_ITEM_TYPE.Container;
	if (thing.isFluidContainer) return SERVER_ITEM_TYPE.Fluid;
	if (thing.isFluid) return SERVER_ITEM_TYPE.Splash;
	return SERVER_ITEM_TYPE.None;
}

export function syncFromThingType(server: ServerItem, thing: ThingType, syncType: boolean, clientVersion: number): void {
	if (syncType) {
		server.type = thingType(thing);
	}

	server.unpassable = thing.isUnpassable;
	server.blockMissiles = thing.blockMissile;
	server.blockPathfinder = thing.blockPathfind;
	server.hasElevation = thing.hasElevation;
	server.multiUse = thing.multiUse;
	server.pickupable = thing.pickupable;
	server.movable = !thing.isUnmoveable;
	server.stackable = thing.stackable;
	server.readable = thing.writable || thing.writableOnce || (thing.isLensHelp && thing.lensHelp === 1112);
	server.rotatable = thing.rotatable;
	server.hangable = thing.hangable;
	server.hookSouth = thing.isVertical;
	server.hookEast = thing.isHorizontal;
	server.ignoreLook = thing.ignoreLook;

	if (clientVersion >= 1010) {
		server.forceUse = thing.forceUse;
		server.fullGround = thing.isFullGround;
	} else {
		server.forceUse = false;
		server.fullGround = false;
	}

	server.isAnimation = thing.frames > 1;

	server.lightLevel = thing.lightLevel;
	server.lightColor = thing.lightColor;

	if (thing.isGround) {
		server.groundSpeed = thing.groundSpeed;
	}

	server.minimapColor = thing.miniMapColor;
	server.maxReadWriteChars = thing.writable ? thing.maxTextLength : 0;
	server.maxReadChars = thing.writableOnce ? thing.maxTextLength : 0;

	if (thing.isGroundBorder) {
		server.stackOrder = TILE_STACK_ORDER.Border;
		server.hasStackOrder = true;
	} else if (thing.isOnBottom) {
		server.stackOrder = TILE_STACK_ORDER.Bottom;
		server.hasStackOrder = true;
	} else if (thing.isOnTop) {
		server.stackOrder = TILE_STACK_ORDER.Top;
		server.hasStackOrder = true;
	} else {
		server.stackOrder = TILE_STACK_ORDER.None;
		server.hasStackOrder = false;
	}

	if (thing.marketName && thing.marketName.length > 0) {
		server.name = thing.marketName;
	}
	if (thing.marketTradeAs !== 0) {
		server.tradeAs = thing.marketTradeAs;
	}
}

export function createServerItemFromThing(thing: ThingType, serverId: number, clientVersion: number): ServerItem {
	const item = createServerItem(serverId, thing.id);
	syncFromThingType(item, thing, true, clientVersion);
	item.spriteHash = new Array(16).fill(0);
	return item;
}

export function thingHasSprites(thing: ThingType): boolean {
	if ((thing.spriteIndex ?? []).some((id) => id > 0)) return true;
	for (const g of thing.frameGroupsData ?? []) {
		if ((g.spriteIndex ?? []).some((id) => id > 0)) return true;
	}
	return false;
}

const FIRST_SERVER_ID = 100;
const LAST_SERVER_ID = 65535;

export const serverIdAllocator = (serverItems: ServerItemData): (() => null | number) => {
	let last = FIRST_SERVER_ID - 1;
	for (const id of serverItems.items.keys()) if (id > last) last = id;
	return () => (last < LAST_SERVER_ID ? ++last : null);
};

export const reconcileServerItems = (
	data: AssetData,
	serverItems: ServerItemData,
	editedClientIds: Set<number>
): Pick<ServerSaveResult, 'synced' | 'created' | 'skipped'> => {
	const nextServerId = serverIdAllocator(serverItems);
	const result = { synced: 0, created: 0, skipped: 0 };

	for (const thing of data.items.values()) {
		const linked = serverItems.byClientId.get(thing.id) ?? [];
		if (linked.length === 0 && thingHasSprites(thing)) {
			const serverId = nextServerId();
			if (serverId === null) {
				result.skipped++;
				continue;
			}
			serverItems.items.set(serverId, createServerItemFromThing(thing, serverId, data.version.value));
			serverItems.byClientId.set(thing.id, [serverId]);
			result.created++;
		}
		if (!editedClientIds.has(thing.id)) continue;
		for (const serverId of linked) {
			const server = serverItems.items.get(serverId);
			if (!server) continue;
			syncFromThingType(server, thing, false, data.version.value);
			result.synced++;
		}
	}

	return result;
};

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/[\t\n\r]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function hasXmlData({ plural, nameXml, article, xmlAttributes }: ServerItem): boolean {
	return !!(nameXml || article || plural || xmlAttributes?.length);
}

function hasEntryData({ plural, nameXml, article, attributes }: ItemsXmlEntry): boolean {
	return !!(nameXml || article || plural || attributes.length);
}

function writeAttrs(attrs: XmlAttr[], indent: string): string {
	let out = '';
	for (const attr of attrs) {
		const valuePart = attr.hasValue === false ? '' : ` value="${escapeXml(attr.value)}"`;
		let extraPart = '';
		for (const [k, v] of attr.extra ?? []) extraPart += ` ${k}="${escapeXml(v)}"`;
		if (attr.children && attr.children.length > 0) {
			out += `${indent}<attribute key="${escapeXml(attr.key)}"${valuePart}${extraPart}>\n`;
			out += writeAttrs(attr.children, indent + '\t');
			out += `${indent}</attribute>\n`;
		} else {
			out += `${indent}<attribute key="${escapeXml(attr.key)}"${valuePart}${extraPart} />\n`;
		}
	}
	return out;
}

function attrSig(a: XmlAttr): unknown[] {
	return [a.tag ? 1 : 0, a.key, a.hasValue === false ? null : a.value, a.extra ?? [], (a.children ?? []).map(attrSig)];
}

function entrySig(nameXml?: string, article?: string, plural?: string, attrs?: XmlAttr[]): string {
	return JSON.stringify([nameXml ?? '', article ?? '', plural ?? '', (attrs ?? []).map(attrSig)]);
}

function xmlSignature(item: ServerItem): string {
	return entrySig(item.nameXml, item.article, item.plural, item.xmlAttributes);
}

function entrySigOf(e: ItemsXmlEntry): string {
	return entrySig(e.nameXml, e.article, e.plural, e.attributes);
}

function writeItemTag(start: ServerItem, end: null | ServerItem): string {
	let tag = '\t<item';
	if (end && end.serverId !== start.serverId) {
		tag += ` fromid="${start.serverId}" toid="${end.serverId}"`;
	} else {
		tag += ` id="${start.serverId}"`;
	}
	if (start.article && start.article.length > 0) tag += ` article="${escapeXml(start.article)}"`;
	if (start.nameXml != null) tag += ` name="${escapeXml(start.nameXml)}"`;
	if (start.plural && start.plural.length > 0) tag += ` plural="${escapeXml(start.plural)}"`;

	const all = start.xmlAttributes ?? [];
	for (const attr of all) {
		if (attr.tag) tag += ` ${attr.key}="${escapeXml(attr.value)}"`;
	}

	const children = all.filter((a) => !a.tag);
	if (children.length > 0) {
		tag += '>\n';
		tag += writeAttrs(children, '\t\t');
		tag += '\t</item>\n';
	} else {
		tag += ' />\n';
	}
	return tag;
}

function orphanToServerItem(id: number, entry: ItemsXmlEntry): ServerItem {
	const item = createServerItem(id, 0);
	applyXmlEntry(item, entry);
	return item;
}

function serializeItemRun(items: ServerItem[]): string {
	const sorted = [...items].sort((a, b) => a.serverId - b.serverId);

	let body = '';
	let i = 0;
	while (i < sorted.length) {
		const item = sorted[i];
		if (!hasXmlData(item)) {
			i++;
			continue;
		}

		const sig = xmlSignature(item);
		const hasChildren = (item.xmlAttributes?.length ?? 0) > 0;
		let end = i;
		if (!hasChildren) {
			while (
				end + 1 < sorted.length &&
				sorted[end + 1].serverId === sorted[end].serverId + 1 &&
				hasXmlData(sorted[end + 1]) &&
				(sorted[end + 1].xmlAttributes?.length ?? 0) === 0 &&
				xmlSignature(sorted[end + 1]) === sig
			) {
				end++;
			}
		}

		body += writeItemTag(item, end > i ? sorted[end] : null);
		i = end + 1;
	}

	return body;
}

const XML_DECLARATION = /^\s*<\?xml[^>]*\?>/;

export function serializeItemsXml(
	items: ServerItem[],
	profileId?: string,
	declaration = '<?xml version="1.0" encoding="UTF-8"?>'
): string {
	const body = serializeItemRun(items);
	const marker = profileId ? `\t<!-- sprite-forge: profile=${profileId} -->\n` : '';
	return `${declaration}\n<items>\n${marker}${body}</items>\n`;
}

interface XmlItemSpan {
	end: number;
	start: number;
	ids: number[];
}

function scanItemSpans(raw: string): XmlItemSpan[] {
	const spans: XmlItemSpan[] = [];
	let i = 0;
	while (i < raw.length) {
		const lt = raw.indexOf('<', i);
		if (lt === -1) break;
		if (raw.startsWith('<!--', lt)) {
			const end = raw.indexOf('-->', lt);
			i = end === -1 ? raw.length : end + 3;
			continue;
		}
		if (/^<item[\s/>]/.test(raw.slice(lt, lt + 6))) {
			const tagEnd = raw.indexOf('>', lt);
			if (tagEnd === -1) break;
			const selfClose = raw[tagEnd - 1] === '/';
			let end = tagEnd + 1;
			if (!selfClose) {
				const close = raw.indexOf('</item>', tagEnd);
				end = close === -1 ? tagEnd + 1 : close + '</item>'.length;
			}
			const head = raw.slice(lt, tagEnd + 1);
			const id = head.match(/\bid\s*=\s*["'](\d+)["']/);
			const from = head.match(/\bfromid\s*=\s*["'](\d+)["']/);
			const to = head.match(/\btoid\s*=\s*["'](\d+)["']/);
			const ids: number[] = [];
			if (id) {
				ids.push(parseInt(id[1], 10));
			} else if (from && to) {
				const f = parseInt(from[1], 10);
				const t = parseInt(to[1], 10);
				if (t >= f && t - f < 100000) for (let x = f; x <= t; x++) ids.push(x);
			}
			spans.push({ ids, end, start: lt });
			i = end;
			continue;
		}
		i = lt + 1;
	}
	return spans;
}

function expandToLine(raw: string, start: number, end: number): [number, number] {
	let a = start;
	while (a > 0 && (raw[a - 1] === ' ' || raw[a - 1] === '\t')) a--;
	if (a > 0 && raw[a - 1] !== '\n') a = start;
	let b = end;
	while (b < raw.length && (raw[b] === ' ' || raw[b] === '\t')) b++;
	if (raw[b] === '\r' && raw[b + 1] === '\n') b += 2;
	else if (raw[b] === '\n') b += 1;
	else b = end;
	return [a, b];
}

export function patchItemsXml(
	raw: string,
	original: Map<number, ItemsXmlEntry>,
	current: Map<number, ServerItem>,
	orphans: undefined | Map<number, ItemsXmlEntry>,
	profileId?: string
): null | string {
	const desired = new Map<number, { sig: string; item: ServerItem }>();
	for (const item of current.values()) {
		if (hasXmlData(item)) desired.set(item.serverId, { item, sig: xmlSignature(item) });
	}
	if (orphans) {
		for (const [id, entry] of orphans) {
			if (desired.has(id) || current.has(id)) continue;
			const item = orphanToServerItem(id, entry);
			if (hasXmlData(item)) desired.set(id, { item, sig: entrySigOf(entry) });
		}
	}

	const spans = scanItemSpans(raw);
	const covered = new Set<number>();
	const edits: { end: number; text: string; start: number }[] = [];
	const newline = raw.includes('\r\n') ? '\r\n' : '\n';
	const serialize = (items: ServerItem[]) => serializeItemRun(items).replace(/\n/g, newline);

	for (const span of spans) {
		if (span.ids.length === 0) continue;
		for (const id of span.ids) covered.add(id);
		const unchanged = span.ids.every((id) => {
			const before = original.get(id);
			const after = desired.get(id);
			if (!before) return false;
			return after ? after.sig === entrySigOf(before) : !hasEntryData(before);
		});
		if (unchanged) continue;
		const keep = span.ids.filter((id) => desired.has(id)).map((id) => desired.get(id)!.item);
		const [a, b] = expandToLine(raw, span.start, span.end);
		edits.push({ end: b, start: a, text: serialize(keep) });
	}

	const fresh = [...desired.keys()].filter((id) => !covered.has(id)).sort((a, b) => a - b);
	if (fresh.length > 0) {
		const closeIdx = raw.lastIndexOf('</items>');
		if (closeIdx === -1) return null;
		const [a] = expandToLine(raw, closeIdx, closeIdx);
		edits.push({ end: a, start: a, text: serialize(fresh.map((id) => desired.get(id)!.item)) });
	}

	edits.sort((x, y) => x.start - y.start || x.end - y.end);
	let out = '';
	let pos = 0;
	for (const e of edits) {
		if (e.start < pos) return null;
		out += raw.slice(pos, e.start) + e.text;
		pos = e.end;
	}
	out += raw.slice(pos);

	if (profileId) {
		const line = `<!-- sprite-forge: profile=${profileId} -->`;
		const m = out.match(PROFILE_MARKER);
		if (m) {
			if (m[1] !== profileId) out = out.replace(PROFILE_MARKER, line);
		} else {
			const open = out.match(/<items[^>]*>/);
			if (!open) return null;
			out = out.replace(open[0], `${open[0]}${newline}\t${line}`);
		}
	}

	try {
		const reparsed = parseItemsXml(out);
		if ([...reparsed.values()].filter(hasEntryData).length !== desired.size) return null;
		for (const [id, d] of desired) {
			const e = reparsed.get(id);
			if (!e || entrySigOf(e) !== d.sig) return null;
		}
	} catch {
		return null;
	}

	return out;
}

const mergeXmlFromDisk = async (sd: ServerItemData, path: string): Promise<void> => {
	const { raw, entries } = await readItemsXml(path).catch((err) => {
		throw new Error(`items.xml changed on disk and can no longer be read, so nothing was saved to it: ${String(err)}`);
	});
	if (raw === sd.xmlRaw) return;

	for (const item of sd.items.values()) {
		const loaded = sd.xmlOriginal?.get(item.serverId) ?? { attributes: [] };
		if (xmlSignature(item) === entrySigOf(loaded)) applyXmlEntry(item, entries.get(item.serverId));
	}
	const removedHere = (id: number) => sd.xmlOriginal?.has(id) && !sd.xmlOrphans?.has(id);
	sd.xmlOrphans = new Map([...entriesWithoutItem(entries, sd.items)].filter(([id]) => !removedHere(id)));
	sd.xmlOriginal = entries;
	sd.xmlExisted = true;
	sd.xmlRaw = raw;
};

const itemsXmlContent = (sd: ServerItemData): null | string => {
	if (sd.xmlRaw === undefined || !sd.xmlOriginal) return null;
	const marksProfile = PROFILE_MARKER.test(sd.xmlRaw) || sd.profileId !== detectedProfileId(sd);
	return patchItemsXml(sd.xmlRaw, sd.xmlOriginal, sd.items, sd.xmlOrphans, marksProfile ? sd.profileId : undefined);
};

const writeItemsXml = async (sd: ServerItemData, path: string, confirmXmlRewrite?: () => Promise<boolean>): Promise<boolean> => {
	let content = itemsXmlContent(sd);
	if (content === null) {
		if (sd.xmlExisted && !(await confirmXmlRewrite?.())) return false;
		const orphans = Array.from(sd.xmlOrphans ?? [], ([id, entry]) => orphanToServerItem(id, entry));
		const declaration = sd.xmlRaw?.match(XML_DECLARATION)?.[0];
		content = serializeItemsXml([...sd.items.values(), ...orphans], sd.profileId, declaration);
	}
	if (content === sd.xmlRaw) return false;

	await invoke('backup_file', { path });
	await invoke('write_text_keeping_encoding', { path, content });
	sd.xmlRaw = content;
	sd.xmlExisted = true;
	sd.xmlOriginal = parseItemsXml(content);
	return true;
};

type ServerSaveRequest = Pick<
	CompileRequest,
	'data' | 'onProgress' | 'modifiedItems' | 'autoSyncServer' | 'modifiedServerIds' | 'confirmXmlRewrite'
>;

export const saveServerItems = async (request: ServerSaveRequest, clientChanged: boolean): Promise<CompileResult> => {
	const { data, onProgress, modifiedItems, autoSyncServer, modifiedServerIds, confirmXmlRewrite } = request;
	const sd = data.serverItems;
	if (!sd || (!clientChanged && modifiedServerIds.size === 0)) return null;

	onProgress('Writing server items...', 1, 1);
	const result: ServerSaveResult = { synced: 0, created: 0, skipped: 0, savedFiles: [] };
	const xmlPath = sd.xmlUnreadable ? undefined : sd.xmlPath;
	if (xmlPath && (await fileExists(xmlPath))) await mergeXmlFromDisk(sd, xmlPath);

	if (sd.otbPath) {
		const edited = Array.from(modifiedItems.values()).filter(({ category }) => category === 'item');
		Object.assign(result, reconcileServerItems(data, sd, new Set(autoSyncServer ? edited.map(({ id }) => id) : [])));
		await invoke('backup_file', { path: sd.otbPath });
		await writeOtb(sd.otbPath, sd.meta, [...sd.items.values()]);
		result.savedFiles.push('items.otb');
	}

	const writesXml = sd.xmlExisted || [...sd.items.values()].some(hasXmlData);
	if (xmlPath && writesXml && (await writeItemsXml(sd, xmlPath, confirmXmlRewrite))) result.savedFiles.push('items.xml');

	return result;
};
