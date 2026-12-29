const CLIENT_VERSION_BY_OTB_MINOR = [
	0, 750, 755, 760, 780, 790, 792, 800, 810, 811, 820, 830, 840, 841, 842, 850, 854, 854, 855, 860, 860, 861, 862, 870, 871, 872,
	873, 900, 910, 920, 940, 944, 944, 944, 944, 946, 950, 952, 953, 954, 960, 961, 963, 970, 980, 981, 982, 983, 985, 986, 1010,
	1020, 1021, 1030, 1031, 1035, 1076, 1098, 1100, 1272, 1281, 1285, 1286, 1287, 1290, 1310
];

const LAST_KNOWN_VERSION = CLIENT_VERSION_BY_OTB_MINOR[CLIENT_VERSION_BY_OTB_MINOR.length - 1];
const LOWEST_CLIENT_VERSION = 700;
const NEWEST_LEGACY_PROFILE_VERSION = 860;

export const otbClientVersion = (minorVersion: number): number =>
	minorVersion >= LOWEST_CLIENT_VERSION ? minorVersion : (CLIENT_VERSION_BY_OTB_MINOR[minorVersion] ?? LAST_KNOWN_VERSION);

export const deduceProfileId = (minorVersion: number): string => {
	const version = otbClientVersion(minorVersion);
	if (version >= 1100) return 'tfs1.6';
	if (version >= 1090) return 'tfs1.2';
	if (version >= 1031) return 'tfs1.1';
	if (version >= 1000) return 'tfs1.0';
	if (version >= 800) return 'tfs0.4';
	return 'tfs0.3.6';
};

export const profileFitsOtb = (profileId: string, minorVersion: number): boolean =>
	profileId !== 'tfs0.3.6' || otbClientVersion(minorVersion) <= NEWEST_LEGACY_PROFILE_VERSION;
