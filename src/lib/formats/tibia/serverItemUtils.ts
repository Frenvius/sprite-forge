import type { ThingType } from './types';
import type { XmlAttr, ServerItem, ServerItemData } from './otb';

import {
	applyXmlEntry,
	usesClientIds,
	createServerItem,
	SERVER_ITEM_TYPE,
	serverIdAllocator,
	createServerItemFromThing
} from './otb';

const highestServerId = (serverItems: ServerItemData): number => {
	let highest = 0;
	for (const id of serverItems.items.keys()) if (id > highest) highest = id;
	return highest;
};

function cloneXmlAttr(attr: XmlAttr): XmlAttr {
	const clone: XmlAttr = { ...attr };
	if (attr.children) clone.children = attr.children.map(cloneXmlAttr);
	if (attr.extra) clone.extra = attr.extra.map(([key, value]) => [key, value]);
	return clone;
}

export function cloneServerItemForClient(source: ServerItem, serverId: number, clientId: number): ServerItem {
	return {
		...source,
		serverId,
		clientId,
		spriteHash: [...source.spriteHash],
		extraAttributes: [...source.extraAttributes],
		xmlAttributes: source.xmlAttributes?.map(cloneXmlAttr)
	};
}

export function duplicateServerItemsForClient(
	serverItems: ServerItemData,
	sourceClientId: number,
	targetClientId: number
): number[] {
	if (sourceClientId === targetClientId) return [];

	const existingTargetIds = serverItems.byClientId.get(targetClientId);
	if (existingTargetIds && existingTargetIds.length > 0) return [];

	const sourceServerIds = serverItems.byClientId.get(sourceClientId) ?? [];
	if (sourceServerIds.length === 0) return [];

	const nextServerId = serverIdAllocator(serverItems);

	const newServerIds: number[] = [];
	for (const sourceServerId of sourceServerIds) {
		const source = serverItems.items.get(sourceServerId);
		if (!source) continue;
		const serverId = usesClientIds(serverItems) ? targetClientId : nextServerId();
		if (serverId === null) continue;

		const duplicate = cloneServerItemForClient(source, serverId, targetClientId);
		serverItems.items.set(duplicate.serverId, duplicate);
		newServerIds.push(duplicate.serverId);
	}

	if (newServerIds.length > 0) {
		serverItems.byClientId.set(targetClientId, newServerIds);
	}

	return newServerIds;
}

export function linkNewServerItem(
	serverItems: ServerItemData,
	thing: ThingType,
	clientVersion: number,
	nextServerId = serverIdAllocator(serverItems)
): boolean {
	if (serverItems.byClientId.get(thing.id)?.length) return false;
	const serverId = usesClientIds(serverItems) ? thing.id : nextServerId();
	if (serverId === null) return false;
	const item = createServerItemFromThing(thing, serverId, clientVersion);
	if (usesClientIds(serverItems)) applyXmlEntry(item, serverItems.xmlOrphans?.get(serverId));
	serverItems.items.set(serverId, item);
	serverItems.byClientId.set(thing.id, [serverId]);
	return true;
}

export function relinkServerItem(serverItems: ServerItemData, item: ServerItem, clientId: number): void {
	const remaining = (serverItems.byClientId.get(item.clientId) ?? []).filter((id) => id !== item.serverId);
	if (remaining.length > 0) serverItems.byClientId.set(item.clientId, remaining);
	else serverItems.byClientId.delete(item.clientId);
	serverItems.byClientId.set(clientId, [...(serverItems.byClientId.get(clientId) ?? []), item.serverId]);
	item.clientId = clientId;
}

export function removeServerItemsForClients(serverItems: ServerItemData, clientIds: number[]): void {
	const toRemove = new Set(clientIds.flatMap((clientId) => serverItems.byClientId.get(clientId) ?? []));
	for (const clientId of clientIds) serverItems.byClientId.delete(clientId);

	if (usesClientIds(serverItems)) {
		for (const serverId of toRemove) serverItems.items.delete(serverId);
		return;
	}

	for (let last = highestServerId(serverItems); toRemove.delete(last); last = highestServerId(serverItems)) {
		serverItems.items.delete(last);
	}
	for (const serverId of toRemove) {
		serverItems.items.set(serverId, { ...createServerItem(serverId, 0), type: SERVER_ITEM_TYPE.Deprecated });
	}
}
