export const EXPERIMENTAL_STATUS = Object.freeze({
  experimental: true,
  featureId: 'P-019',
  label: 'Experimental: Perplexity Project (Space) Mode',
  remoteDeletionSupported: false,
});

export const MAX_UPLOAD_FILE_BYTES = 1_500_000;
export const MAX_PERPLEXITY_ATTACHMENTS = 30;
export const DEFAULT_MAX_FILES = 15;
export const DEFAULT_TIMEOUT_MS = 25_000;
export const PROCESSING_TIMEOUT_MS = 20_000;
export const MAX_SCANNED_DIRS = 200;

export const IGNORED_UPLOAD_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'target',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode-test',
  'coverage',
  '.perplexicode',
  '.kilocode',
  '.perkilo',
]);

export const IGNORED_UPLOAD_DIRS_LOWER = new Set(
  [...IGNORED_UPLOAD_DIRS].map((dir) => dir.toLowerCase())
);

export const CODE_PRIORITY_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php',
  '.json', '.yaml', '.yml', '.toml', '.md', '.sql', '.sh',
  '.html', '.css', '.scss', '.vue', '.svelte', '.gradle',
]);

export const MANIFEST_CANDIDATES = [
  'package.json',
  'tsconfig.json',
  'Cargo.toml',
  'pyproject.toml',
  'go.mod',
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
];

export const SECRET_FILE_REGEXES = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)[^/]+\.env($|\.)/i,
  /\.(pem|key|ppk|p12|pfx|jks|keystore|kdbx)$/i,
  /(^|\/)(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/i,
  /(^|\/)(?:\.(?:npmrc|pypirc|netrc|git-credentials|aws)|_netrc)$/i,
  /(^|\/)\.aws\//i,
  /(^|\/)(secrets?|credentials?)\.(json|ya?ml|toml|env|txt)$/i,
];

export const SECRET_TEMPLATE_ALLOWLIST = /(^|\/)\.env\.(example|sample|template|dist|schema)$/i;

export const LOCKFILE_REGEX = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/i;

export const PROJECT_SPACE_ERROR_CODES = Object.freeze({
  ERR_PROJECT_DISABLED: 'ERR_PROJECT_DISABLED',
  ERR_CONSENT_REQUIRED: 'ERR_CONSENT_REQUIRED',
  ERR_CONSENT_DENIED: 'ERR_CONSENT_DENIED',
  ERR_UNSUPPORTED_PLAN: 'ERR_UNSUPPORTED_PLAN',
  ERR_ACCOUNT_UNAVAILABLE: 'ERR_ACCOUNT_UNAVAILABLE',
  ERR_ACCOUNT_MISMATCH: 'ERR_ACCOUNT_MISMATCH',
  ERR_UNKNOWN_OUTCOME_PENDING: 'ERR_UNKNOWN_OUTCOME_PENDING',
  ERR_POLICY_DENIED: 'ERR_POLICY_DENIED',
  ERR_SECRET_DETECTED: 'ERR_SECRET_DETECTED',
  ERR_SYMLINK_ESCAPE: 'ERR_SYMLINK_ESCAPE',
  ERR_INVALID_WORKSPACE: 'ERR_INVALID_WORKSPACE',
  ERR_ABORTED: 'ERR_ABORTED',
  ERR_TIMEOUT: 'ERR_TIMEOUT',
  ERR_NETWORK_FAILED: 'ERR_NETWORK_FAILED',
  ERR_PARTIAL_UPLOAD: 'ERR_PARTIAL_UPLOAD',
});
