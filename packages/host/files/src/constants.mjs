export const MAX_READ_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_READ_LINES = 500;
export const MAX_READ_CHARS = 40_000;
export const MAX_LIST_ENTRIES = 400;
export const MAX_SEARCH_MATCHES = 300;
export const MAX_SEARCH_FILES = 5000;
export const MAX_SEARCH_FILE_BYTES = 1024 * 1024; // 1 MB
export const MAX_DIFF_PREVIEW_LINES = 1500;
export const BINARY_SNIFF_BYTES = 8192;

export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.gradle',
  'target',
  'Pods',
  'DerivedData',
  '.parcel-cache',
  'coverage',
  '.pytest_cache',
  '.mypy_cache',
  'vendor',
]);

export const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.zip', '.gz', '.tgz', '.rar', '.7z',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.class', '.jar', '.wasm',
  '.mp3', '.mp4', '.mov', '.avi',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.sqlite', '.db', '.vsix', '.node', '.o', '.a', '.pyc',
]);

export const FILE_ERROR_CODES = Object.freeze({
  ERR_PERMISSION_DENIED: 'ERR_PERMISSION_DENIED',
  ERR_PROJECT_CHANGED: 'ERR_PROJECT_CHANGED',
  ERR_INVALID_APPROVAL: 'ERR_INVALID_APPROVAL',
  ERR_STALE_DOCUMENT: 'ERR_STALE_DOCUMENT',
  ERR_UNSAVED_DOCUMENT: 'ERR_UNSAVED_DOCUMENT',
  ERR_SYMLINK_ESCAPE: 'ERR_SYMLINK_ESCAPE',
  ERR_FILE_TOO_LARGE: 'ERR_FILE_TOO_LARGE',
  ERR_BINARY_FILE: 'ERR_BINARY_FILE',
  ERR_NOT_FOUND: 'ERR_NOT_FOUND',
  ERR_IS_DIRECTORY: 'ERR_IS_DIRECTORY',
  ERR_NOT_DIRECTORY: 'ERR_NOT_DIRECTORY',
  ERR_OS_PERMISSION_DENIED: 'ERR_OS_PERMISSION_DENIED',
  ERR_INVALID_OPERATION: 'ERR_INVALID_OPERATION',
});
