import { CanvasFrame } from "../lib/CanvasFrame";
import { app, fs, PathModule, url } from "../native_apis";

const RASTER_EXTENSIONS = new Set([
	'png', 'jpg', 'jpeg', 'bmp', 'gif', 'tif', 'tiff', 'webp', 'jfif'
]);

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	bmp: 'image/bmp',
	gif: 'image/gif',
	tif: 'image/tiff',
	tiff: 'image/tiff',
	webp: 'image/webp',
	jfif: 'image/jpeg'
};

const EXT_BY_MIME: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/jpg': 'jpg',
	'image/bmp': 'bmp',
	'image/x-bmp': 'bmp',
	'image/gif': 'gif',
	'image/tiff': 'tif',
	'image/webp': 'webp'
};

export function isRasterReferenceSource(source?: string | null): boolean {
	if (typeof source !== 'string' || !source) return false;
	if (/^data:image\//i.test(source)) return true;
	const clean = source.split(/[?#]/)[0];
	return /\.(png|jpe?g|bmp|gif|tiff?|webp|jfif)$/i.test(clean);
}

export function isLocalReferenceSource(source?: string | null): boolean {
	if (!isApp || typeof source !== 'string' || !source) return false;
	if (/^(data|blob):/i.test(source) || /^https?:\/\//i.test(source)) return false;
	if (source.startsWith('file://')) return true;
	return !!(PathModule && typeof PathModule.isAbsolute === 'function' && PathModule.isAbsolute(source));
}

export function referenceSourceToPath(source: string): string {
	if (source.startsWith('file://')) {
		try {
			return url.fileURLToPath(source.split(/[?#]/)[0]);
		} catch (error) {
			console.warn('[ReferenceImage] Could not convert file URL to path', source, error);
			return decodeURIComponent(source.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, ''));
		}
	}
	return source.split(/[?#]/)[0];
}

/**
 * Convert a stored reference source into an <img>/<source> URL.
 * Filesystem paths are encoded as file: URLs so literal % characters in
 * file names are not interpreted as percent-encoding.
 */
export function resolveReferenceImageURL(source: string, cacheVersion = 0): string {
	if (!source) return '';
	if (/^(data|blob):/i.test(source) || /^https?:\/\//i.test(source)) return source;

	if (isLocalReferenceSource(source) && url?.pathToFileURL) {
		try {
			const fileURL = url.pathToFileURL(referenceSourceToPath(source));
			if (cacheVersion > 0) {
				fileURL.searchParams.set('bb_ref_cache_version', String(cacheVersion));
			}
			return fileURL.href;
		} catch (error) {
			console.warn('[ReferenceImage] Could not create file URL', source, error);
		}
	}

	if (cacheVersion > 0) {
		return source + (source.includes('?') ? '&' : '?') + `bb_ref_cache_version=${cacheVersion}`;
	}
	return source;
}

/**
 * Return a self-contained data URL for a reference image. Local files are
 * copied byte-for-byte when possible; otherwise the decoded DOM image is
 * rasterized to PNG.
 */
export function referenceDataURL(source: string, img?: HTMLImageElement | null): string | null {
	if (!source) return null;
	if (source.startsWith('data:')) return source;

	if (isLocalReferenceSource(source)) {
		const filePath = referenceSourceToPath(source);
		try {
			if (fs?.existsSync?.(filePath)) {
				const ext = PathModule.extname(filePath).slice(1).toLowerCase();
				const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
				return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
			}
		} catch (error) {
			console.warn('[ReferenceImage] Could not embed local reference image', source, error);
		}
	}

	if (img && img.complete && img.naturalWidth > 0) {
		try {
			return new CanvasFrame(img).canvas.toDataURL('image/png');
		} catch (error) {
			console.warn('[ReferenceImage] Could not rasterize reference image', source, error);
		}
	}
	return null;
}

export class ReferenceAssetStore {
	static instance: ReferenceAssetStore | null = null;

	directory: string;

	constructor() {
		const userData = app?.getPath?.('userData');
		if (!userData || !PathModule || !fs) {
			throw new Error('Reference asset storage is only available in the desktop app');
		}
		this.directory = PathModule.join(userData, 'reference_library_assets');
		fs.mkdirSync(this.directory, {recursive: true});
	}

	static get(): ReferenceAssetStore | null {
		if (!isApp || !fs || !app || !PathModule || !url) return null;
		if (!ReferenceAssetStore.instance) {
			try {
				ReferenceAssetStore.instance = new ReferenceAssetStore();
			} catch (error) {
				console.warn('[ReferenceImage] Reference asset store unavailable', error);
				return null;
			}
		}
		return ReferenceAssetStore.instance;
	}

	assetPathFor(uuid: string, source: string): string {
		let ext = '';
		if (source.startsWith('data:')) {
			const mime = /^data:([^;,]+)/i.exec(source)?.[1]?.toLowerCase() || '';
			ext = EXT_BY_MIME[mime] || '';
		} else {
			ext = PathModule.extname(referenceSourceToPath(source)).slice(1).toLowerCase();
		}
		if (ext === 'jpeg') ext = 'jpg';
		if (!RASTER_EXTENSIONS.has(ext)) ext = 'png';
		return PathModule.join(this.directory, `${uuid || guid()}.${ext}`);
	}

	isManagedPath(targetPath: string): boolean {
		if (!targetPath) return false;
		const relative = PathModule.relative(this.directory, targetPath);
		return !!relative && !relative.startsWith('..') && !PathModule.isAbsolute(relative);
	}

	persist(uuid: string, source: string, img?: HTMLImageElement | null): string | null {
		if (!source) return null;
		const targetPath = this.assetPathFor(uuid, source);

		if (source.startsWith('data:')) {
			const commaIndex = source.indexOf(',');
			const header = source.slice(0, commaIndex);
			const payload = source.slice(commaIndex + 1);
			if (/;base64/i.test(header)) {
				fs.writeFileSync(targetPath, payload, {encoding: 'base64'});
			} else {
				fs.writeFileSync(targetPath, decodeURIComponent(payload), 'utf8');
			}
			return targetPath;
		}

		if (isLocalReferenceSource(source)) {
			const sourcePath = referenceSourceToPath(source);
			if (PathModule.resolve(sourcePath) === PathModule.resolve(targetPath)) {
				return targetPath;
			}
			if (fs.existsSync(sourcePath)) {
				fs.copyFileSync(sourcePath, targetPath);
				return targetPath;
			}
		}

		const embedded = referenceDataURL(source, img);
		if (embedded && embedded !== source) {
			return this.persist(uuid, embedded, img);
		}
		return null;
	}

	remove(path?: string | null): void {
		if (!path || !this.isManagedPath(path)) return;
		try {
			fs.unlinkSync(path);
		} catch (error) {
			if ((error as {code?: string} | null)?.code !== 'ENOENT') {
				console.warn('[ReferenceImage] Could not remove reference asset', path, error);
			}
		}
	}
}

export interface ReferenceAssetBacked {
	uuid: string;
	source: string;
	img?: HTMLImageElement;
	_global_asset_path?: string;
	_global_asset_signature?: string;
	_global_asset_source_length?: number;
}

export function referenceFileSignature(filePath: string): string {
	const stat = fs.statSync(filePath);
	return `${stat.size}:${stat.mtimeMs}:${stat.ino}:${stat.birthtimeMs}`;
}

/**
 * Persist one global-library image outside the JSON/localStorage heap.
 * Repeated saves reuse the same managed file unless the source changed.
 */
export function persistGlobalReferenceAsset(ref: ReferenceAssetBacked): string | null {
	const store = ReferenceAssetStore.get();
	if (!store || !ref.source) return null;
	const source = ref.source;

	if (isLocalReferenceSource(source)) {
		const sourcePath = referenceSourceToPath(source);
		if (store.isManagedPath(sourcePath)) return sourcePath;

		const targetPath = store.assetPathFor(ref.uuid, source);
		const sameTarget = !!ref._global_asset_path &&
			PathModule.resolve(ref._global_asset_path) === PathModule.resolve(targetPath);

		if (sameTarget && fs.existsSync(targetPath)) {
			try {
				const signature = referenceFileSignature(sourcePath);
				if (ref._global_asset_signature === signature) return targetPath;
				ref._global_asset_signature = signature;
			} catch (error) {
				console.warn('[ReferenceImage] Could stat global reference source', sourcePath, error);
			}
		}

		const persistedPath = store.persist(ref.uuid, source, ref.img);
		if (persistedPath) {
			if (ref._global_asset_path && ref._global_asset_path !== persistedPath) {
				store.remove(ref._global_asset_path);
			}
			ref._global_asset_path = persistedPath;
			try {
				ref._global_asset_signature = referenceFileSignature(sourcePath);
			} catch {}
		}
		return persistedPath;
	}

	if (source.startsWith('data:')) {
		const targetPath = store.assetPathFor(ref.uuid, source);
		if (
			ref._global_asset_path === targetPath &&
			ref._global_asset_source_length === source.length &&
			fs.existsSync(targetPath)
		) {
			return targetPath;
		}
		const persistedPath = store.persist(ref.uuid, source, ref.img);
		if (persistedPath) {
			ref._global_asset_path = persistedPath;
			ref._global_asset_source_length = source.length;
		}
		return persistedPath;
	}

	const persistedPath = store.persist(ref.uuid, source, ref.img);
	if (persistedPath) ref._global_asset_path = persistedPath;
	return persistedPath;
}
