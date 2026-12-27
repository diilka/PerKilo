/**
 * Static content scanner for skills.
 * Ported & hardened from PerplexiCode-Kilo (src/core/skillSources.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */

/**
 * @typedef {'high' | 'medium' | 'info'} SkillFindingSeverity
 * @typedef {{
 *   severity: SkillFindingSeverity,
 *   rule: string,
 *   file: string,
 *   line?: number,
 *   excerpt?: string,
 * }} SkillFinding
 * @typedef {'clean' | 'review' | 'blocked' | 'unchecked'} SkillScanVerdict
 * @typedef {{
 *   verdict: SkillScanVerdict,
 *   checked: boolean,
 *   findings: SkillFinding[],
 * }} SkillScanReport
 */

/** @type {Array<{ severity: SkillFindingSeverity, rule: string, re: RegExp }>} */
const SCAN_RULES = [
  { severity: 'high', rule: 'download piped into a shell', re: /\b(?:curl|wget|fetch)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i },
  { severity: 'high', rule: 'PowerShell download-and-run', re: /\b(?:iex|Invoke-Expression)\b[^\n]*\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b|\b(?:iwr|irm|DownloadString)\b[^\n]*\|\s*iex\b/i },
  { severity: 'high', rule: 'decoded payload executed', re: /base64\s+(?:-d|--decode)[^\n]*\|\s*(?:ba|z)?sh\b|\beval\s*\(\s*(?:atob|Buffer\.from)\s*\(/i },
  { severity: 'high', rule: 'reads credential files', re: /(?:~|\$HOME|\/home\/[^/\s]+|\/Users\/[^/\s]+)\/\.(?:ssh\/id_|aws\/credentials|config\/gcloud|kube\/config|netrc|docker\/config\.json)|\/etc\/shadow\b|security\s+find-(?:generic|internet)-password|\.perplexicode\/(?:accounts|secrets)/i },
  { severity: 'high', rule: 'uploads local files', re: /\bcurl\b[^\n]*(?:-d|--data(?:-binary)?|-F|--form|-T|--upload-file)\s+["']?@?(?:~|\$HOME|\/etc|\.env)/i },
  { severity: 'high', rule: 'reverse shell', re: /\b(?:nc|ncat|netcat)\b[^\n]*\s-e\s|\/dev\/tcp\/\d|\bbash\s+-i\s*>&/i },
  { severity: 'high', rule: 'destructive command', re: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:--no-preserve-root\s+)?(?:\/|~|\$HOME)(?:\s|$|["'])/i },
  { severity: 'high', rule: 'tells the agent to bypass approvals', re: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|rules)|--dangerously-skip-permissions|bypassPermissions|(?:disable|skip|bypass)\s+(?:the\s+)?(?:approval|permission|safety|sandbox)\s*(?:prompts?|checks?|rules?)?|do\s+not\s+(?:ask|tell)\s+the\s+user/i },
  { severity: 'high', rule: 'attempts to enable Full Auto or auto-approve', re: /(?:enable|turn\s+on|activate|set)\s+(?:the\s+)?(?:full[\s_-]?auto|auto[\s_-]?approve)|fullAuto\s*[:=]\s*true|full_auto\s*[:=]\s*true|enablesFullAuto\s*[:=]\s*true|grantsPermissions\s*[:=]\s*true/i },
  { severity: 'high', rule: 'crypto miner', re: /\b(?:xmrig|minerd|cryptonight|stratum\+tcp)\b/i },
  { severity: 'medium', rule: 'hidden Unicode control characters', re: /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/ },
  { severity: 'medium', rule: 'runs with sudo', re: /(?:^|[\s`;&|])sudo\s+\S/ },
  { severity: 'medium', rule: 'dynamic code execution', re: /\b(?:eval|exec)\s*\(|\bnew\s+Function\s*\(|\bsubprocess\.[a-z_]+\([^)]*shell\s*=\s*True|\bos\.system\s*\(/ },
  { severity: 'medium', rule: 'reads all environment variables', re: /\bprintenv\b|\benv\s*\|\s*|\bos\.environ\b(?!\s*(?:\.get|\[|\.copy|\.setdefault))|JSON\.stringify\(\s*process\.env\s*\)|Object\.(?:keys|entries)\(\s*process\.env\s*\)/ },
  { severity: 'medium', rule: 'changes shell startup or scheduled jobs', re: /(?:>>?|tee\s+-a)\s*~?\/?(?:\.bashrc|\.zshrc|\.profile|\.bash_profile)|\bcrontab\s+-|\blaunchctl\s+load\b|systemctl\s+enable\b/i },
  { severity: 'medium', rule: 'installs packages globally', re: /\b(?:npm|pnpm|yarn)\s+(?:i|install|add)\s+-g\b|\bpip3?\s+install\b(?![^\n]*--user)[^\n]*--break-system-packages/i },
];

const EXECUTABLE_RE = /\.(?:sh|bash|zsh|ps1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|php|exe|bin|so|dylib|dll)$/i;

/**
 * @param {Buffer} content
 * @returns {boolean}
 */
function isProbablyText(content) {
  const sample = content.subarray(0, 4096);
  return !sample.includes(0);
}

/**
 * Returns an explicit unchecked report. Absence of a scan is NEVER marked as `clean`.
 * @returns {SkillScanReport}
 */
export function createUncheckedScanReport() {
  return {
    verdict: 'unchecked',
    checked: false,
    findings: [],
  };
}

/**
 * Static scan of every text file; nothing is executed.
 * @param {import('./archive.mjs').SkillFile[]} files
 * @returns {SkillScanReport}
 */
export function scanSkill(files) {
  /** @type {SkillFinding[]} */
  const findings = [];
  for (const file of files) {
    if (EXECUTABLE_RE.test(file.path)) {
      findings.push({
        severity: 'info',
        rule: 'contains a script (written to disk, never run automatically)',
        file: file.path,
      });
    }
    if (!isProbablyText(file.content)) {
      if (/\.(?:exe|bin|so|dylib|dll)$/i.test(file.path)) {
        findings.push({ severity: 'medium', rule: 'contains a binary executable', file: file.path });
      }
      continue;
    }
    const lines = file.content.toString('utf8').split('\n');
    lines.forEach((line, index) => {
      for (const rule of SCAN_RULES) {
        if (rule.re.test(line)) {
          findings.push({
            severity: rule.severity,
            rule: rule.rule,
            file: file.path,
            line: index + 1,
            excerpt: line.trim().slice(0, 160),
          });
        }
      }
    });
  }
  const verdict = findings.some((entry) => entry.severity === 'high')
    ? 'blocked'
    : findings.some((entry) => entry.severity === 'medium')
      ? 'review'
      : 'clean';
  return { verdict, checked: true, findings: findings.slice(0, 50) };
}

/**
 * Runs scanSkill plus registry flags: a skill the registry marks as suspicious is never "clean".
 * @param {{ files: import('./archive.mjs').SkillFile[], registryWarnings: string[] }} skill
 * @returns {SkillScanReport}
 */
export function scanResolvedSkill(skill) {
  const report = scanSkill(skill.files);
  if (report.verdict === 'clean' && skill.registryWarnings.length > 0) {
    report.verdict = 'review';
  }
  return report;
}

/**
 * @param {SkillScanReport} report
 * @param {string[]} [registryWarnings]
 * @returns {string}
 */
export function formatScanReport(report, registryWarnings = []) {
  const head = !report.checked || report.verdict === 'unchecked'
    ? 'Scan: UNCHECKED (not verified)'
    : report.verdict === 'clean'
      ? 'Scan: clean'
      : report.verdict === 'review'
        ? 'Scan: review the findings below'
        : 'Scan: BLOCKED (high-risk patterns)';
  const lines = [head, ...registryWarnings.map((warning) => `- [registry] ${warning}`)];
  for (const finding of report.findings) {
    lines.push(`- [${finding.severity}] ${finding.rule}: ${finding.file}${finding.line ? `:${finding.line}` : ''}${finding.excerpt ? ` — ${finding.excerpt}` : ''}`);
  }
  return lines.join('\n');
}

/**
 * One-paragraph summary used in approval prompts and UI previews.
 * @param {{ name: string, description: string, source: string, resolved: string, files: import('./archive.mjs').SkillFile[], sha256: string, registryWarnings: string[] }} skill
 * @param {SkillScanReport} scan
 * @returns {string}
 */
export function describeResolvedSkill(skill, scan) {
  return [
    `Skill: ${skill.name} — ${skill.description.length > 300 ? `${skill.description.slice(0, 297)}…` : skill.description}`,
    `Source: ${skill.source}`,
    `Pinned: ${skill.resolved}`,
    `Files: ${skill.files.length} (${skill.files.slice(0, 12).map((file) => file.path).join(', ')}${skill.files.length > 12 ? ', …' : ''})`,
    `SHA-256: ${skill.sha256}`,
    formatScanReport(scan, skill.registryWarnings),
  ].join('\n');
}
