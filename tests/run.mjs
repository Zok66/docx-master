#!/usr/bin/env node
/**
 * docx-master 回归测试 —— 零依赖。
 *
 *   node tests/run.mjs            # 全部检查
 *   node tests/run.mjs --quiet    # 只打印失败项
 *   node tests/run.mjs --smoke    # 额外跑 tests/cases/*.json（需要能 spawn 子进程）
 *
 * 检查五类事实：
 *   1. 结构契约 —— frontmatter 合法、体积上限、description 长度
 *   2. 规则契约 —— tests/contract.json 里每条"不可丢失的强制规则"仍出现在 SKILL.md
 *   3. 资源契约 —— 契约清单里声明的 references / scripts 文件真实存在
 *   4. 链接完整性 —— 所有 md 的相对链接（含 #锚点）可解析
 *   5. 格式字段契约 —— scripts/apply.js 的 schema 字段与 contract.json 双向一致，
 *      且契约要求的字段说明仍写在指定参考文件里（防"引擎支持但文档漏记"）
 *
 * 退出码：0 = 全绿；1 = 有失败项。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const QUIET = process.argv.includes('--quiet');
const SMOKE = process.argv.includes('--smoke');

const C = {
  ok: '\u001b[32m', bad: '\u001b[31m', dim: '\u001b[2m',
  bold: '\u001b[1m', off: '\u001b[0m',
};

let pass = 0;
const failures = [];

function ok(label) {
  pass++;
  if (!QUIET) console.log(`  ${C.ok}✓${C.off} ${label}`);
}
function bad(label, detail) {
  failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
  console.log(`  ${C.bad}✗${C.off} ${label}${detail ? `\n      ${C.dim}${detail}${C.off}` : ''}`);
}
function group(name) {
  if (!QUIET) console.log(`\n${C.bold}${name}${C.off}`);
}

// ---------- 工具函数 ----------

/** GitHub 风格锚点（支持 CJK）：lowercase → 去标点 → 每个空白字符转一个连字符，重复标题加 -1/-2 */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\p{M}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

function stripInlineMd(t) {
  return t
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

/** 抽出 md 里所有 ATX 标题的 slug */
function headingSlugs(md) {
  const seen = new Map();
  const out = new Set();
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^(#{1,6})\s+(.*)$/);
    if (!m) continue;
    const base = slugify(stripInlineMd(m[2]));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

function walkMd(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '__pycache__') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkMd(p, acc);
    else if (e.name.endsWith('.md')) acc.push(p);
  }
  return acc;
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

/**
 * First working Python 3 on this machine, or null.
 *
 * `pro/` is an optional toolchain, so a missing interpreter must skip the
 * tests that need it rather than fail the suite — but silently passing them
 * would be worse: a broken chart builder would then look green.
 */
function findPython() {
  const candidates = [
    process.env.DOCX_MASTER_PYTHON,
    'python',
    'python3',
    'C:/Users/PC/.workbuddy/binaries/python/envs/default/Scripts/python.exe',
  ];
  for (const cmd of candidates) {
    if (!cmd) continue;
    const r = spawnSync(cmd, ['-c', 'import sys;print(sys.version_info[0])'], {
      encoding: 'utf8', timeout: 20000,
    });
    if (r.status === 0 && (r.stdout || '').trim() === '3') return cmd;
  }
  return null;
}

// ---------- 1. 结构契约 ----------

group('结构契约');

const contract = JSON.parse(fs.readFileSync(path.join(HERE, 'contract.json'), 'utf8'));
const skillMdPath = path.join(ROOT, 'SKILL.md');
const skillMd = fs.readFileSync(skillMdPath, 'utf8');
const skillBytes = Buffer.byteLength(skillMd, 'utf8');

const fm = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
if (!fm) {
  bad('SKILL.md 有合法 frontmatter');
} else {
  ok('SKILL.md 有合法 frontmatter');
  const fmBody = fm[1];
  const name = fmBody.match(/^name:\s*(.+)$/m);
  const desc = fmBody.match(/^description:\s*"([\s\S]*?)"\s*$/m);
  name && name[1].trim() === 'docx-master'
    ? ok('frontmatter name = docx-master')
    : bad('frontmatter name = docx-master', name ? `实际 "${name[1].trim()}"` : '缺失');
  desc
    ? ok(`frontmatter description 存在（${desc[1].length} 字符）`)
    : bad('frontmatter description 存在');

  if (desc && desc[1].length > contract.skillMdDescriptionMaxChars) {
    bad(`description ≤ ${contract.skillMdDescriptionMaxChars} 字符`,
      `实际 ${desc[1].length} —— 触发条件不该塞能力清单全量`);
  } else if (desc) {
    ok(`description ≤ ${contract.skillMdDescriptionMaxChars} 字符`);
  }
}

skillBytes <= contract.skillMdMaxBytes
  ? ok(`SKILL.md 体积 ≤ ${contract.skillMdMaxBytes} B（实际 ${skillBytes} B）`)
  : bad(`SKILL.md 体积 ≤ ${contract.skillMdMaxBytes} B`, `实际 ${skillBytes} B —— 该下移到 references/`);

// ---------- 2. 规则契约 ----------

group('规则契约（不可丢失的强制规则）');

const textCache = new Map([['SKILL.md', skillMd]]);
function textOf(relFile) {
  if (!textCache.has(relFile)) {
    const p = path.join(ROOT, relFile);
    textCache.set(relFile, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  }
  return textCache.get(relFile);
}

for (const { phrase, why, in: inFile } of contract.skillMdRequiredPhrases) {
  const target = inFile ?? 'SKILL.md';
  const text = textOf(target);
  if (text === null) {
    bad(`保留：${phrase}`, `规则声明的定义处 ${target} 不存在`);
  } else if (text.includes(phrase)) {
    ok(`保留：${phrase}  ${C.dim}(${target})${C.off}`);
  } else {
    bad(`保留：${phrase}`, `${target} 中已找不到。原因：${why}`);
  }
}

// ---------- 3. 资源契约 ----------

group('资源契约');

for (const f of contract.requiredReferenceFiles) {
  fs.existsSync(path.join(ROOT, f)) ? ok(`存在 ${f}`) : bad(`存在 ${f}`, '文件缺失');
}
for (const f of contract.requiredScripts) {
  fs.existsSync(path.join(ROOT, f)) ? ok(`存在 ${f}`) : bad(`存在 ${f}`, '文件缺失');
}
for (const { file, heading, why } of contract.readmeRequiredHeadings || []) {
  const p = path.join(ROOT, file);
  const hit = fs.existsSync(p) &&
    fs.readFileSync(p, 'utf8').split(/\r?\n/).some((line) => line.trim() === heading);
  hit ? ok(`${file} 含「${heading}」`) : bad(`${file} 含「${heading}」`, why);
}

// ---------- 4. 链接完整性 ----------

group('链接完整性');

const mdFiles = walkMd(ROOT).filter(
  (p) => !p.includes(path.sep + '.git' + path.sep),
);
const slugCache = new Map();
function slugsOf(file) {
  if (!slugCache.has(file)) slugCache.set(file, headingSlugs(fs.readFileSync(file, 'utf8')));
  return slugCache.get(file);
}

let linkCount = 0;
for (const file of mdFiles) {
  const md = fs.readFileSync(file, 'utf8');
  const re = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(md))) {
    const target = m[1];
    if (/^(https?:|mailto:|tel:|data:)/.test(target)) continue;
    if (target.startsWith('#')) continue; // 同文件锚点自查在下面统一做
    linkCount++;

    const [rawPath, anchor] = target.split('#');
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(rawPath));
    if (!fs.existsSync(resolved)) {
      bad(`链接可解析：${rel(file)} → ${target}`, '目标文件不存在');
      continue;
    }
    if (anchor && resolved.endsWith('.md')) {
      const slugs = slugsOf(resolved);
      slugs.has(anchor)
        ? ok(`锚点有效：${rel(file)} → ${target}`)
        : bad(`锚点有效：${rel(file)} → ${target}`, `目标标题 slug 不存在（可能标题被改动）`);
    }
  }
  // 同文件纯锚点
  const re2 = /\[[^\]]*\]\((#[^)\s]+)\)/g;
  while ((m = re2.exec(md))) {
    const anchor = m[1].slice(1);
    slugsOf(file).has(anchor)
      ? ok(`同文件锚点：${rel(file)} → #${anchor}`)
      : bad(`同文件锚点：${rel(file)} → #${anchor}`, '本文件无此标题');
  }
}
if (linkCount === 0) bad('存在可校验的相对链接', '一个都没扫到 —— 正则或文件集有问题');

// ---------- 5. 格式字段契约 ----------

group('格式字段契约（schema ↔ contract.json）');

if (contract.formatFieldContract) {
  const ffc = contract.formatFieldContract;
  const applySrc = fs.readFileSync(path.join(ROOT, 'scripts', 'apply.js'), 'utf8');

  /** 从 `{` 起做括号平衡扫描，返回该对象的源码片段 */
  function objSlice(fromIdx) {
    const i = applySrc.indexOf('{', fromIdx);
    if (i < 0) return '';
    let depth = 0;
    for (let k = i; k < applySrc.length; k++) {
      if (applySrc[k] === '{') depth++;
      else if (applySrc[k] === '}') {
        depth--;
        if (depth === 0) return applySrc.slice(i, k + 1);
      }
    }
    return '';
  }
  /** 只取单级缩进的键 —— 嵌套对象（如 shading 的 fill/color）不算顶层字段 */
  function topFields(text) {
    return text.split('\n')
      .map((line) => line.match(/^\t([A-Za-z][A-Za-z0-9]*):/))
      .filter(Boolean)
      .map((m) => m[1]);
  }

  const actual = {};
  for (const [scope, meta] of Object.entries(ffc.sources)) {
    const marker = meta.symbol === 'styleFormatFields'
      ? 'const styleFormatFields = {'
      : `const ${meta.symbol} = strictObject({`;
    const idx = applySrc.indexOf(marker);
    if (idx < 0) { bad(`定位 ${meta.symbol}`, `${meta.file} 中找不到该定义 —— 改名或删除了？`); continue; }
    actual[scope] = topFields(objSlice(idx));
  }

  for (const [scope, meta] of Object.entries(ffc.sources)) {
    const real = actual[scope];
    if (!real) continue;
    const declared = ffc[scope] ?? [];
    const added = real.filter((f) => !declared.includes(f));
    const gone = declared.filter((f) => !real.includes(f));
    added.length
      ? bad(`${scope} 字段已登记`, `源码新增、契约未登记：${added.join(', ')}\n      同步 tests/contract.json → formatFieldContract.${scope}，并把字段写进 ${meta.doc}`)
      : ok(`${scope} 字段已登记（${real.length} 个）`);
    gone.length
      ? bad(`${scope} 契约无孤儿`, `契约有、源码已删：${gone.join(', ')} —— 文档里也不该再写`)
      : ok(`${scope} 契约无孤儿`);
  }

  for (const rule of ffc.mustDocumentIn ?? []) {
    const text = textOf(rule.doc);
    if (text === null) { bad(`文档化：${rule.field}`, `${rule.doc} 不存在`); continue; }
    text.includes(rule.phrase)
      ? ok(`文档化：${rule.field}（${rule.scopes.join(' / ')}）→ ${rule.doc}`)
      : bad(`文档化：${rule.field}`, `${rule.doc} 已找不到「${rule.phrase}」。原因：${rule.why}`);
  }
}

// ---------- 6. 代码行行距契约 ----------

// 「代码 diff 演示的行距必须紧凑」是不可协商的规范，不是风格偏好：
// 倍数行距（w:lineRule="auto"）会被 docGrid 乘算 —— 1.3 × 15.6pt = 20.3pt，
// 实测色带 42.7px 而 9pt 字墨迹仅 19px，整块松散 2.28 倍。所以这里把规范
// 变成可执行守卫：直接向 diff_demo 索要它合成的配置，验证每一行代码样式
// 都用 pt 固定值（exact）、段前后为 0，且数值等于字号 × 1.45。
// 只检查源码字符串是不够的 —— 有人把 exact 改回倍数，源码照样能编译通过。
// 同一段还守卫「底纹全覆盖」：Diff* 样式缺 shading.fill 时成品会露出白底行，
// 而白底行在视觉上等同于「省略/空行」，破坏 diff 的增删对应关系。
if (fs.existsSync(path.join(ROOT, 'scripts', 'diff_demo.js'))) {
  group('代码行行距契约（diff_demo 合成配置）');

  const fixture = path.join(ROOT, 'tests', 'cases', 'diff-demo.patch');
  const r = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'diff_demo.js'),
    '--from-diff', fixture, '--emit-config', '-',
    '--out', path.join(ROOT, 'tests', 'cases', '.tmp-lineheight-guard.docx'),
  ], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

  if (r.status !== 0 || !r.stdout.trim().startsWith('{')) {
    bad('diff_demo 可导出配置', `exit ${r.status}；stdout 不是 JSON：${(r.stderr || r.stdout || '').split('\n')[0]}`);
  } else {
    let cfg = null;
    try { cfg = JSON.parse(r.stdout); } catch (e) { bad('配置是合法 JSON', e.message); }

    const codeStyles = (cfg?.styles ?? []).filter((s) => /^Diff/.test(s.id));
    codeStyles.length >= 4
      ? ok(`代码行样式齐备（${codeStyles.map((s) => s.id).join(' / ')}）`)
      : bad('代码行样式齐备', `只找到 ${codeStyles.length} 个 Diff* 样式（期望 ≥4：FileHead / Del / Ins / Ctx）`);

    for (const s of codeStyles) {
      const ls = s.lineSpacing;
      const want = `${Math.round(s.size * 1.45 * 10) / 10}pt`;
      // 数字 = 倍数（auto）；只有 "13.1pt" 这种带单位字符串才是 exact 固定值
      if (typeof ls !== 'string' || !/^\d+(\.\d+)?pt$/.test(ls)) {
        const asMultiple = typeof ls === 'number' ? `（会被当作 ${ls} 倍，docGrid 再乘 15.6pt）` : '';
        bad(`${s.id} 行距必须是固定值`, `lineSpacing=${JSON.stringify(ls)} —— 数字被解析为「倍数」即 w:lineRule="auto"${asMultiple}，必须写 "字号 × 1.45" 的 pt 字符串（exact），见 references/diff-demo.md`);
      } else if (ls !== want) {
        bad(`${s.id} 行距数值`, `lineSpacing=${ls}，按 ${s.size}pt 字号应为 ${want}`);
      } else {
        ok(`${s.id} 行距 exact ${ls}`);
      }
      (s.spaceBefore === 0 && s.spaceAfter === 0)
        ? ok(`${s.id} 段前后为 0`)
        : bad(`${s.id} 段前后必须为 0`, `spaceBefore=${s.spaceBefore} spaceAfter=${s.spaceAfter} —— 非零间距会在相邻色带之间撕出白缝`);

      // 底纹全覆盖：红/绿/灰三色带就是 diff 的语义，白底行会被读成「此处省略」。
      const fill = s.shading?.fill;
      typeof fill === 'string' && /^[0-9A-Fa-f]{6}$/.test(fill)
        ? ok(`${s.id} 底纹 ${fill}`)
        : bad(`${s.id} 必须有底纹`, `shading.fill=${JSON.stringify(fill)} —— 代码行不得留白底，上下文行用 EEF1F4，见 references/diff-demo.md「底纹必须全覆盖」`);
    }
    // 文件头三色契约：标签 / 文件名深蓝 / +N 绿 / −M 红。整行单色会把统计
    // 数字降级成灰注释；这里不硬编码色值，而是要求文件头 run 里同时出现
    // 「与 DiffIns 字色相同」「与 DiffDel 字色相同」以及第三种颜色（文件名）。
    const blocks = (cfg?.edits ?? []).flatMap((e) => (Array.isArray(e.with) ? e.with : e.block ? [e.block] : []));
    const headBlock = blocks.find((b) => b && b.styleId === 'DiffFileHead');
    const runColors = (headBlock?.text ?? []).filter((r) => r?.format?.color).map((r) => String(r.format.color).toUpperCase());
    const insColor = cfg?.styles?.find((x) => x.id === 'DiffIns')?.color?.toUpperCase();
    const delColor = cfg?.styles?.find((x) => x.id === 'DiffDel')?.color?.toUpperCase();
    if (!headBlock) {
      bad('文件头存在', 'emit-config 的块里找不到 styleId=DiffFileHead 的段落');
    } else if (runColors.includes(insColor) && runColors.includes(delColor) && new Set(runColors).size >= 3) {
      ok(`文件头三色（${[...new Set(runColors)].join(' / ')}）`);
    } else {
      bad('文件头三色', `run 颜色 ${JSON.stringify(runColors)}；需含 DiffIns 字色 ${insColor}、DiffDel 字色 ${delColor}，并有第三种色（文件名深蓝）—— 单一色值等于统计数字不可辨`);
    }
  }
}

// ---------- 7. smoke（可选） ----------

if (SMOKE) {
  group('smoke cases');
  const casesDir = path.join(HERE, 'cases');
  const files = fs.existsSync(casesDir)
    ? fs.readdirSync(casesDir).filter((f) => f.endsWith('.json') && !f.endsWith('.config.json'))
    : [];
  if (!files.length) {
    ok('无 smoke case（tests/cases/*.json 为空，跳过）');
  }
  for (const f of files) {
    const spec = JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8'));
    // Two case shapes: an apply-config fixture (`config`), or a tool that
    // synthesises its own config (`script` + `args`, e.g. diff_demo).
    const isScript = Boolean(spec.script);
    const entry = path.resolve(ROOT, isScript ? spec.script : "scripts/apply.js");
    const cfg = spec.config ? path.resolve(ROOT, spec.config) : null;
    if (!fs.existsSync(entry)) { bad(`case ${spec.name}`, `入口不存在 ${isScript ? spec.script : "scripts/apply.js"}`); continue; }
    if (!isScript && !cfg) { bad(`case ${spec.name}`, "缺少 config"); continue; }
    if (!isScript && !fs.existsSync(cfg)) { bad(`case ${spec.name}`, `config 不存在 ${spec.config}`); continue; }
    const args = isScript
      ? [...(spec.args || []).map((a) => (a.startsWith("-") ? a : path.resolve(ROOT, a))), "--dry-run"]
      : ["--dry-run", cfg];
    const r = spawnSync(process.execPath, [entry, ...args], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000,
    });
    const want = spec.expectExit ?? 0;
    const got = r.status ?? -1;
    if (got === want) ok(`case ${spec.name}（exit ${got}）`);
    else bad(`case ${spec.name}`, `期望 exit ${want}，实际 ${got}\n      ${(r.stderr || r.stdout || '').split('\n').slice(0, 6).join('\n      ')}`);
  }
}

// ---------- 8. 角标契约 ----------
//
// set_script 的核心承诺不是"能设置 vertAlign"（apply 也能），而是"切分后
// 两侧格式不变"。这条只能靠真实产出断言：造一个 [5] 被拆成三个 run、且
// 中间那个带粗体的段落，跑完必须仍然粗体，旁边的红色 m2 必须完全不动。

group('角标契约');

{
  const os = await import('node:os');
  const { g: DocxReader } = await import('../scripts/_shared/xml-utils.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-script-'));
  const run = (entry, args) =>
    spawnSync(process.execPath, [path.join(ROOT, entry), ...args], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000,
    });

  const cfgPath = path.join(tmp, 'mk.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    output: path.join(tmp, 'a.docx'),
    styles: [{ id: 'BodyText', name: 'Body Text', fontCJK: '宋体', size: 12 }],
    edits: [{
      op: 'insert-after', at: { type: 'paragraph', index: 1 },
      content: [{
        type: 'paragraph', styleId: 'BodyText',
        text: [
          { text: '该观点见文献[' },
          { text: '5', format: { bold: true } },
          { text: ']，另见 m' },
          { text: '2', format: { color: 'C00000' } },
          { text: ' 与 CO' },
          { text: '2' },
          { text: '。' },
        ],
      }],
    }],
  }), 'utf8');

  const mk = run('scripts/apply.js', [cfgPath]);
  if (mk.status !== 0) {
    bad('角标 fixture 生成', (mk.stderr || mk.stdout || '').split('\n').slice(0, 4).join(' '));
  } else {
    const sup = run('scripts/set_script.js', [
      path.join(tmp, 'a.docx'), '--pattern', '\\[\\d+\\]', '--to', 'superscript',
      '--out', path.join(tmp, 'b.docx'),
    ]);
    if (sup.status !== 0) {
      bad('set_script 转上标', (sup.stderr || sup.stdout || '').split('\n').slice(0, 4).join(' '));
    } else {
      const reader = await DocxReader.open(path.join(tmp, 'b.docx'));
      const xml = await reader.readXml('word/document.xml');
      const text = (await import('../scripts/_shared/xml-utils.js')).v(xml);

      const vaCount = (text.match(/<w:vertAlign w:val="superscript"\/>/g) || []).length;
      vaCount === 3
        ? ok('跨 run 命中切成 3 个上标 run（[ / 5 / ]）')
        : bad('跨 run 命中切成 3 个上标 run（[ / 5 / ]）', `实际 ${vaCount} 个`);

      // 中间那个 run 原本是粗体：切分必须原样带走 rPr。
      const boldSup = /<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<w:b\/>(?:(?!<\/w:rPr>)[\s\S])*?<w:vertAlign w:val="superscript"\/>/.test(text);
      boldSup ? ok('切分后保留原 run 的粗体') : bad('切分后保留原 run 的粗体', '上标 run 丢了 w:b');

      // 未命中的红色 m2 必须一个字节都没动。
      const redUntouched = /<w:color w:val="C00000"\/>/.test(text) &&
        !/<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<w:color w:val="C00000"\/>(?:(?!<\/w:rPr>)[\s\S])*?<w:vertAlign/.test(text);
      redUntouched ? ok('未命中的 run 格式不变（红色 m2 未被动过）') : bad('未命中的 run 格式不变（红色 m2 未被动过）', '红色 run 被改写');

      // 幂等：再跑一次不应产生新改动。
      const again = run('scripts/set_script.js', [
        path.join(tmp, 'b.docx'), '--pattern', '\\[\\d+\\]', '--to', 'superscript',
        '--out', path.join(tmp, 'c.docx'),
      ]);
      /已是目标状态/.test(again.stdout || '') && again.status === 0
        ? ok('幂等：重复运行不重复设置')
        : bad('幂等：重复运行不重复设置', (again.stdout || '').split('\n').slice(0, 3).join(' '));

      // 撤销：--to baseline 必须移除 vertAlign。
      const undo = run('scripts/set_script.js', [
        path.join(tmp, 'b.docx'), '--pattern', '\\[\\d+\\]', '--to', 'baseline',
        '--out', path.join(tmp, 'd.docx'),
      ]);
      if (undo.status !== 0) {
        bad('--to baseline 撤销上标', (undo.stderr || '').split('\n').slice(0, 3).join(' '));
      } else {
        const dXml = (await import('../scripts/_shared/xml-utils.js')).v(
          await (await DocxReader.open(path.join(tmp, 'd.docx'))).readXml('word/document.xml'),
        );
        !/w:vertAlign/.test(dXml)
          ? ok('--to baseline 撤销上标（vertAlign 全部移除）')
          : bad('--to baseline 撤销上标（vertAlign 全部移除）', '仍有 vertAlign 残留');
      }

      // verify 的新断言类型必须真的能判对错。
      const vPath = path.join(tmp, 'v.json');
      fs.writeFileSync(vPath, JSON.stringify({
        file: path.join(tmp, 'b.docx'),
        assert: [
          { type: 'superscriptCount', min: 3 },
          { type: 'scriptText', text: '[5]', script: 'superscript', eq: 1 },
          { type: 'scriptText', text: '[9]', script: 'superscript', eq: 0 },
        ],
      }), 'utf8');
      const v = run('scripts/verify.js', [vPath]);
      v.status === 0
        ? ok('verify superscriptCount / scriptText 断言可用')
        : bad('verify superscriptCount / scriptText 断言可用', (v.stdout || '').split('\n').filter((l) => /FAIL|unknown/.test(l)).slice(0, 3).join(' '));

      const vBad = path.join(tmp, 'vbad.json');
      fs.writeFileSync(vBad, JSON.stringify({
        file: path.join(tmp, 'b.docx'),
        assert: [{ type: 'scriptText', text: '[5]', script: 'subscript', eq: 1 }],
      }), 'utf8');
      const vb = run('scripts/verify.js', [vBad]);
      vb.status !== 0
        ? ok('verify 角标断言能判出错误（subscript 时 exit≠0）')
        : bad('verify 角标断言能判出错误（subscript 时 exit≠0）', '假阳性：错误的断言被判为通过');
    }
  }

  // Unicode 假角标：² 必须变成 ASCII + 真上标，方向由字符决定。
  const uniCfg = path.join(tmp, 'uni.json');
  fs.writeFileSync(uniCfg, JSON.stringify({
    output: path.join(tmp, 'u.docx'),
    styles: [{ id: 'BodyText', name: 'Body Text', fontCJK: '宋体', size: 12 }],
    edits: [{
      op: 'insert-after', at: { type: 'paragraph', index: 1 },
      content: [{ type: 'paragraph', styleId: 'BodyText', text: '面积 25 m²，二氧化碳 CO₂。' }],
    }],
  }), 'utf8');
  const umk = run('scripts/apply.js', [uniCfg]);
  if (umk.status !== 0) {
    bad('Unicode fixture 生成', (umk.stderr || '').split('\n').slice(0, 3).join(' '));
  } else {
    const un = run('scripts/set_script.js', [
      path.join(tmp, 'u.docx'), '--normalize-unicode', '--out', path.join(tmp, 'u2.docx'),
    ]);
    if (un.status !== 0) {
      bad('--normalize-unicode 归一假角标', (un.stderr || '').split('\n').slice(0, 3).join(' '));
    } else {
      const uXml = (await import('../scripts/_shared/xml-utils.js')).v(
        await (await DocxReader.open(path.join(tmp, 'u2.docx'))).readXml('word/document.xml'),
      );
      const plain = uXml.replace(/<[^>]+>/g, '');
      const noUnicode = !/[²³₂]/.test(plain);
      const hasBoth = /vertAlign w:val="superscript"/.test(uXml) && /vertAlign w:val="subscript"/.test(uXml);
      noUnicode && hasBoth
        ? ok('--normalize-unicode：² → 上标、₂ → 下标，字符已换 ASCII')
        : bad('--normalize-unicode：² → 上标、₂ → 下标，字符已换 ASCII', `残留Unicode=${!noUnicode} 方向=${hasBoth}`);
      /25 m2/.test(plain)
        ? ok('--normalize-unicode 不误伤普通数字（25 保持正体）')
        : bad('--normalize-unicode 不误伤普通数字（25 保持正体）', `实际文本 ${JSON.stringify(plain.slice(0, 40))}`);
    }
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 回收站拦截时忽略 */ }
}

// ---------- 9. 图表契约 ----------
//
// chart op 的承诺不是"能插个图"，而是"每种 kind 生成各自合法的 plotArea"。
// 旧实现把 6 种 kind 全塞进柱状图骨架：`<c:pieChart>` 里出现 `<c:barDir>`，
// 渲染器宽容所以看不出，Word 会判文件损坏。只有读真实产出的 chart XML 才能
// 拦住这类缺陷；再补一条百分比缩放——`0.00%` 格式码会显示时除以 100，值不
// 跟着缩就是 71.43 → 7143.00%。

group('图表契约');

{
  const py = findPython();
  if (!py) {
    ok('图表契约跳过（未找到 python，pro/ 为可选工具链）');
  } else {
    const os = await import('node:os');
    const { g: DocxReader } = await import('../scripts/_shared/xml-utils.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-chart-'));
    const runNode = (entry, args) =>
      spawnSync(process.execPath, [path.join(ROOT, entry), ...args], {
        cwd: ROOT, encoding: 'utf8', timeout: 180000,
      });
    const runPy = (cfg) =>
      spawnSync(py, [path.join(ROOT, 'scripts/extend/extend.py'), cfg], {
        cwd: ROOT, encoding: 'utf8', timeout: 180000,
      });

    const base = path.join(tmp, 'base.docx');
    const mkCfg = path.join(tmp, 'mk.json');
    fs.writeFileSync(mkCfg, JSON.stringify({
      output: base,
      styles: [{ id: 'BodyText', name: 'Body Text', fontCJK: '宋体', size: 12 }],
      edits: [{
        op: 'insert-after', at: { type: 'paragraph', index: 1 },
        content: [1, 2, 3].map((n) => ({
          type: 'paragraph', styleId: 'BodyText', text: `锚点${n}`,
        })),
      }],
    }), 'utf8');
    const mk = runNode('scripts/apply.js', [mkCfg]);
    if (mk.status !== 0) {
      bad('图表 fixture 生成', (mk.stderr || '').split('\n').slice(0, 3).join(' '));
    } else {
      const cats = ['甲', '乙', '丙'];
      const series = [{ name: '占比', values: [50, 30, 20] }];
      const rows = [['类别', '占比'], ['甲', 50], ['乙', 30], ['丙', 20]];
      const cfg = {
        source: base,
        output: path.join(tmp, 'out.docx'),
        operations: [
          { op: 'chart', at: { paragraphIndex: 3 }, kind: 'pie', categories: cats,
            series, rows, labels: { show_percent: true } },
          { op: 'chart', at: { paragraphIndex: 2 }, kind: 'barh', categories: cats,
            series, rows },
          { op: 'chart', at: { paragraphIndex: 1 }, kind: 'doughnut', categories: cats,
            series, rows },
        ],
      };
      const cfgPath = path.join(tmp, 'c.json');
      fs.writeFileSync(cfgPath, JSON.stringify(cfg), 'utf8');
      const r = runPy(cfgPath);
      if (r.status !== 0) {
        bad('chart 生成三种类型', (r.stderr || r.stdout || '').split('\n').slice(0, 4).join(' '));
      } else {
        const doc = await DocxReader.open(cfg.output);
        // readXml returns a parsed DOM; the assertions below need raw markup,
        // and reading a binary part as XML throws — readText for both.
        const read = async (n) => {
          try { return (await doc.readText(n)) || ''; } catch { return ''; }
        };
        const entries = doc.listEntries();
        const pie = await read('word/charts/chart1.xml');
        const barh = await read('word/charts/chart2.xml');
        const dough = await read('word/charts/chart3.xml');

        // 1. 每种 kind 落在自己的 chart group 里，且不带柱状图专属子元素
        /<c:pieChart>/.test(pie) && !/barDir/.test(pie) && !/gapWidth/.test(pie)
          ? ok('pie 用 pieChart 结构，不含 barDir / gapWidth')
          : bad('pie 用 pieChart 结构，不含 barDir / gapWidth',
                `pieChart=${/<c:pieChart>/.test(pie)} barDir=${/barDir/.test(pie)}`);
        /<c:barDir val="bar"\/>/.test(barh)
          ? ok('barh 的 barDir=bar（横向）')
          : bad('barh 的 barDir=bar（横向）', '未找到 barDir val="bar"');
        /<c:doughnutChart>/.test(dough) && /<c:holeSize val="\d+"\/>/.test(dough)
          ? ok('doughnut 用 doughnutChart 且带 holeSize')
          : bad('doughnut 用 doughnutChart 且带 holeSize',
                `chart=${/<c:doughnutChart>/.test(dough)} hole=${/<c:holeSize/.test(dough)}`);

        // 2. varyColors：饼/环形逐点配色必须 1，柱状必须 0
        /<c:pieChart><c:varyColors val="1"\/>/.test(pie) &&
        /<c:doughnutChart><c:varyColors val="1"\/>/.test(dough)
          ? ok('饼 / 环形 varyColors=1（逐点配色）')
          : bad('饼 / 环形 varyColors=1（逐点配色）', 'varyColors 不是 1');
        /<c:barChart><c:barDir val="bar"\/><c:grouping val="\w+"\/><c:varyColors val="0"\/>/.test(barh)
          ? ok('条形图 varyColors=0（不逐柱配色）')
          : bad('条形图 varyColors=0（不逐柱配色）', 'varyColors 不是 0');

        // 3. 嵌入工作簿是"双击改数"的载体，缺了图就只是静态画
        const books = ['chart1', 'chart2', 'chart3']
          .filter((n) => entries.includes(`word/embeddings/${n}-data.xlsx`)).length;
        books === 3
          ? ok('三个图表各带一份嵌入工作簿（双击可改数）')
          : bad('三个图表各带一份嵌入工作簿（双击可改数）', `实际 ${books}/3`);

        // 4. 自动编号：三次插入不能互相覆盖
        const names = await read('[Content_Types].xml');
        const chartCount = (names.match(/charts\/chart\d+\.xml/g) || []).length;
        chartCount === 3
          ? ok('多图表自动编号（chart1/2/3 共存）')
          : bad('多图表自动编号（chart1/2/3 共存）', `Content_Types 里 ${chartCount} 个 chart part`);
      }

      // 5. 饼 / 环形标签：外置、逐点、带引导线、排成单列
      //
      // 三个渲染器（Word / WPS / LibreOffice）都不会给环形图的 outEnd 标签
      // 做避让：十几个窄扇区会把标签压成环带上一团。所以标签坐标由本工具
      // 算好写进 manualLayout，并逐点挂 c:leaderLines。这里守的就是"算好"
      // 这件事——坐标缺失、或退化回全在环内，都算缺陷。
      const leadCats = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
      const leadVals = [40, 15, 12, 10, 9, 8, 6];
      const lcfg = {
        source: base,
        output: path.join(tmp, 'lead.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'doughnut',
          categories: leadCats,
          series: [{ name: '占比', values: leadVals }],
          rows: [['类别', '占比'], ...leadCats.map((c, i) => [c, leadVals[i]])],
          labels: { numFmt: '0.0%', leaderColor: 'slice' },
        }],
      };
      const lPath = path.join(tmp, 'lead.json');
      fs.writeFileSync(lPath, JSON.stringify(lcfg), 'utf8');
      const lr = runPy(lPath);
      if (lr.status !== 0) {
        bad('环形图逐点标签生成', (lr.stderr || '').split('\n').slice(0, 3).join(' '));
      } else {
        const ldoc = await DocxReader.open(lcfg.output);
        let lx = '';
        try { lx = (await ldoc.readText('word/charts/chart1.xml')) || ''; } catch { /* */ }
        const dLbls = (lx.match(/<c:dLbl>/g) || []).length;
        dLbls === leadCats.length
          ? ok(`环形图每个扇区一个 c:dLbl（${leadCats.length} 个）`)
          : bad('环形图每个扇区一个 c:dLbl', `实际 ${dLbls} 个`);
        /<c:showLeaderLines val="1"\/>/.test(lx) && /<c:leaderLines>/.test(lx)
          ? ok('环形图标签带引导线（showLeaderLines + leaderLines）')
          : bad('环形图标签带引导线',
                `show=${/<c:showLeaderLines val="1"\/>/.test(lx)} lines=${/<c:leaderLines>/.test(lx)}`);
        /<c:dLblPos val="outEnd"\/>/.test(lx)
          ? ok('饼 / 环形标签默认外置（dLblPos=outEnd）')
          : bad('饼 / 环形标签默认外置（dLblPos=outEnd）', '未找到 outEnd');
        const coords = [...lx.matchAll(/<c:x val="(-?[\d.]+)"\/><c:y val="(-?[\d.]+)"\/>/g)]
          .map((m) => [parseFloat(m[1]), parseFloat(m[2])]);
        /<c:xMode val="factor"\/><c:yMode val="factor"\/>/.test(lx)
          ? ok('环形图用 factor 相对偏移（WPS 才会把左栏推出环外）')
          : bad('环形图用 factor 相对偏移', '未找到 factor 模式');
        const xs = [...new Set(coords.map((c) => c[0]))];
        // Only crowded slices are pushed into a column; the rest get a tiny
        // calm offset that never triggers a leader line. So x takes at most
        // four values: ±LABEL_CALM_OFFSET and LABEL_SIDED_LEFT/RIGHT.
        const calmX = 0.10;
        const allowedX = new Set([calmX, -calmX, -0.20, 0.15]);
        xs.length >= 2 && xs.length <= 4 &&
          xs.every((v) => allowedX.has(v)) &&
          xs.some((v) => v < 0) && xs.some((v) => v > 0)
          ? ok('左右分栏 x 落在贴边/外置允许集合（引导线段短）')
          : bad('左右分栏 x 落在贴边/外置允许集合', `x=${xs.join(',')}`);
        /<c:dPt>/.test(lx) && (lx.match(/<c:dPt>/g) || []).length === leadCats.length
          ? ok('每个扇区一个 c:dPt（配色可跟随引导线）')
          : bad('每个扇区一个 c:dPt', `实际 ${(lx.match(/<c:dPt>/g) || []).length} 个`);
        // 不交叉的充分条件：扇区只归属同侧一栏（屏幕 x ∝ sin(中点角)），
        // 同侧纵向顺序交给渲染器；顶部微推只做垂直均布收尾。
        const lvTotal = leadVals.reduce((s, v) => s + v, 0);
        let acc = 0;
        const mids = leadVals.map((v) => {
          const m = (acc + v / lvTotal * 180) * Math.PI / 180;
          acc += v / lvTotal * 360;
          return m;
        });
        const byX = {}, byY = {};
        for (const b of lx.match(/<c:dLbl>[\s\S]*?<\/c:dLbl>/g) || []) {
          const idx = (b.match(/<c:idx val="(\d+)"\/>/) || [])[1];
          const cx = b.match(/<c:x val="(-?[\d.]+)"\/>/);
          const cy = b.match(/<c:y val="(-?[\d.]+)"\/>/);
          if (idx !== undefined && cx) byX[+idx] = +cx[1];
          if (idx !== undefined && cy) byY[+idx] = +cy[1];
        }
        const wrong = Object.entries(byX)
          .filter(([i, xv]) => (xv > 0) !== (Math.sin(mids[+i]) >= 0));
        wrong.length === 0
          ? ok('扇区按 sin(中点角) 归属同侧（引导线不横穿环）')
          : bad('扇区按 sin(中点角) 归属同侧', `错栏 ${wrong.length} 个`);
        const order = [...mids.keys()].sort((i, j) => Math.cos(mids[j]) - Math.cos(mids[i]));
        const nudged = Object.entries(byY).filter(([, y]) => y !== 0);
        nudged.length <= 2 && (!nudged.length || byY[order[0]] < 0)
          ? ok('顶部微推只作用于最上标签（垂直均布收尾）')
          : bad('顶部微推只作用于最上标签', `非零 y ${nudged.length} 个`);
        // "Only crowded slices get a leader line": WPS draws a line exactly
        // when |x| exceeds the calm offset. Recompute the crowd set from the
        // cached values and require the two to agree point by point.
        const crowded = new Set(leadVals
          .map((v, i) => [v / lvTotal, i])
          .filter(([s]) => s < 0.10)
          .map(([, i]) => i));
        const misplaced = Object.entries(byX)
          .filter(([i, xv]) => crowded.has(+i) !== (Math.abs(xv) > calmX + 1e-6));
        misplaced.length === 0
          ? ok('拥挤扇区外置带引导线、不挤扇区贴边无引导线')
          : bad('拥挤扇区外置带引导线、不挤扇区贴边无引导线',
                `不符 ${misplaced.map(([i]) => i).join(',')}，拥挤集=${[...crowded].join(',')}`);
        coords.every((c) => Math.abs(c[0]) <= 0.25 && Math.abs(c[1]) <= 0.15)
          ? ok('factor 偏移受短线上限约束（|x|≤0.25, |y|≤0.15）')
          : bad('factor 偏移受短线上限约束', JSON.stringify(coords.slice(0, 3)));
        /<c:leaderLines><c:spPr>[\s\S]*?<a:gradFill[\s\S]*?<a:gsLst>[\s\S]*?<\/c:leaderLines>/.test(lx)
          ? ok('引导线为系列级硬色带渐变（彩色且对应扇区）')
          : bad('引导线为系列级硬色带渐变', '未找到 gradFill 色带');
        (lx.match(/<c:leaderLines>/g) || []).length === 1
          ? ok('引导线只写系列级一处（CT_DLbl 无此子元素）')
          : bad('引导线只写系列级一处', `实际 ${(lx.match(/<c:leaderLines>/g) || []).length} 处`);
      }

      // 5b. 三维饼图（≤6 项）：纳入饼族标签标准，但不得写手动坐标
      const p3cfg = {
        source: base,
        output: path.join(tmp, 'pie3d.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'pie3d',
          categories: ['A', 'B', 'C', 'D', 'E'],
          series: [{ name: '占比', values: [42, 26.5, 18, 9.5, 4] }],
          rows: [['类别', '占比'], ['A', 42], ['B', 26.5], ['C', 18], ['D', 9.5], ['E', 4]],
          labels: { show_percent: true, numFmt: '0.0%' },
        }],
      };
      const p3Path = path.join(tmp, 'pie3d.json');
      fs.writeFileSync(p3Path, JSON.stringify(p3cfg), 'utf8');
      const p3r = runPy(p3Path);
      if (p3r.status !== 0) {
        bad('pie3d 饼族标签生成', (p3r.stderr || p3r.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        let p3 = '';
        try {
          const d3 = await DocxReader.open(p3cfg.output);
          p3 = (await d3.readText('word/charts/chart1.xml')) || '';
        } catch { /* */ }
        const nLbl = (p3.match(/<c:dLbl>/g) || []).length;
        const nLine = (p3.match(/<c:leaderLines>/g) || []).length;
        // CT_DLbl has no leaderLines child: only the SERIES-level block is
        // legal, and WPS drops anything written per point.
        nLbl === 5 && nLine === 1
          ? ok('pie3d 逐点 c:dLbl(5) + 系列级引导线(1，CT_DLbl 无 leaderLines)')
          : bad('pie3d 逐点 c:dLbl + 系列级引导线', `dLbl=${nLbl} lines=${nLine}`);
        /<c:leaderLines><c:spPr>[\s\S]*?<a:gradFill[\s\S]*?<a:gsLst>[\s\S]*?<\/c:leaderLines>/.test(p3)
          ? ok('引导线用硬色带渐变分色（每条线取相应扇区色）')
          : bad('引导线用硬色带渐变分色', '未找到 a:gradFill / a:gsLst');
        !/<c:dLbl>[\s\S]*?<c:leaderLines>[\s\S]*?<\/c:dLbl>/.test(p3)
          ? ok('逐点 c:dLbl 内不写非法 leaderLines')
          : bad('逐点 c:dLbl 内不写非法 leaderLines', '检测到逐点块');
        /<c:dLblPos val="outEnd"\/>/.test(p3)
          ? ok('pie3d 默认 dLblPos=outEnd（不再回退 WPS 默认布局）')
          : bad('pie3d 默认 dLblPos=outEnd', '未找到 outEnd');
        !/<c:x val=/.test(p3)
          ? ok('≤6 扇区不写手动坐标（标签贴各自扇区，偏移为零）')
          : bad('≤6 扇区不写手动坐标', '检测到 c:x');
        /<c:showVal val="0"\/>/.test(p3) && /<c:showPercent val="1"\/>/.test(p3)
          ? ok('% 格式下 showVal 与 showPercent 互斥（不出现重复数字）')
          : bad('% 格式下 showVal 与 showPercent 互斥', '仍会打印两遍同一数字');
      }

      // 5c. 单色引导线（leaderLines: "slice"）：一条折线 = 一个扇区色
      //
      // 原生 c:leaderLines 全图只有一个 a:ln；WPS 把 a:gradFill 映射到每条
      // 线自身，一条线会被切成多色。slice 模式关掉原生线，在图表所在段落里
      // 逐条画可编辑的 a:custGeom 折线：从扇区外缘沿径向出一小段再折向标签，
      // 每条一个 solidFill。这里守的正是「单色 + 折线 + 颜色对得上扇区」。
      const slcfg = {
        source: base, output: path.join(tmp, 'slice.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'doughnut',
          categories: leadCats,
          series: [{ name: '占比', values: leadVals }],
          rows: [['类别', '占比'], ...leadCats.map((c, i) => [c, leadVals[i]])],
          labels: { numFmt: '0.0%', leaderLines: 'slice' },
        }],
      };
      const slPath = path.join(tmp, 'slice.json');
      fs.writeFileSync(slPath, JSON.stringify(slcfg), 'utf8');
      const slr = runPy(slPath);
      if (slr.status !== 0) {
        bad('slice 单色折线引导线生成', (slr.stderr || slr.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        const sd = await DocxReader.open(slcfg.output);
        let sx = '', sdDoc = '';
        try {
          sx = (await sd.readText('word/charts/chart1.xml')) || '';
          sdDoc = (await sd.readText('word/document.xml')) || '';
        } catch { /* */ }
        /<c:showLeaderLines val="0"\/>/.test(sx) && !/<c:leaderLines>/.test(sx)
          ? ok('slice 模式关闭原生引导线（不再有系列级渐变色带）')
          : bad('slice 模式关闭原生引导线', '仍在写 showLeaderLines / leaderLines');
        const anchors = (sdDoc.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/g) || [])
          .filter((s) => /name="引导线 \d+"/.test(s));
        const slTotal = leadVals.reduce((s, v) => s + v, 0);
        const slCrowded = new Set(leadVals
          .map((v, i) => [v / slTotal, i]).filter(([s]) => s < 0.10).map(([, i]) => i));
        anchors.length === slCrowded.size
          ? ok(`slice 每条拥挤扇区一条引导线（${anchors.length} 条）`)
          : bad('slice 每条拥挤扇区一条引导线', `线=${anchors.length} 拥挤=${slCrowded.size}`);
        anchors.every((s) => /<a:custGeom>[\s\S]*?<a:path\b/.test(s) && /<a:lnTo>/.test(s))
          ? ok('slice 引导线是可编辑 custGeom 折线（外缘出发并带折角）')
          : bad('slice 引导线是可编辑 custGeom 折线', '退化成直线或缺 path');
        anchors.every((s) => !/<a:gradFill/.test(s) &&
          /<a:ln\b[^>]*><a:solidFill><a:srgbClr val="[0-9A-Fa-f]{6}"\/><\/a:solidFill>/.test(s))
          ? ok('slice 每条线单一纯色（无渐变色带）')
          : bad('slice 每条线单一纯色', '出现 gradFill 或缺 solidFill');
        const dpt = new Map();
        for (const b of sx.match(/<c:dPt>[\s\S]*?<\/c:dPt>/g) || []) {
          const i = (b.match(/<c:idx val="(\d+)"\/>/) || [])[1];
          const c = (b.match(/<a:srgbClr val="([0-9A-Fa-f]{6})"/) || [])[1];
          if (i !== undefined && c) dpt.set(+i, c.toUpperCase());
        }
        const want = [...slCrowded].map((i) => dpt.get(i)).sort();
        const got = anchors
          .map((s) => (s.match(/<a:ln\b[^>]*><a:solidFill><a:srgbClr val="([0-9A-Fa-f]{6})"\/><\/a:solidFill>/) || [])[1])
          .filter(Boolean).map((c) => c.toUpperCase()).sort();
        JSON.stringify(got) === JSON.stringify(want)
          ? ok('slice 引导线颜色与对应扇区色一致')
          : bad('slice 引导线颜色与对应扇区色一致', `${got.join(',')} vs ${want.join(',')}`);
        const rid = ((await (async () => {
          try { return (await sd.readText('word/_rels/document.xml.rels')) || ''; } catch { return ''; }
        })()).match(/Id="([^"]+)"[^>]*Target="charts\/chart1\.xml"/) || [])[1];
        (sdDoc.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [])
          .some((p) => rid && p.includes(`r:id="${rid}"`) && p.includes('name="引导线 1"'))
          ? ok('slice 引导线与图表同段落锚定（重排不漂移）')
          : bad('slice 引导线与图表同段落锚定', '形状落在图表段落之外');
        const vOk = path.join(tmp, 'vslice.json');
        fs.writeFileSync(vOk, JSON.stringify({
          file: slcfg.output, assert: [{ type: 'chartLabelLayout', eq: 0 }],
        }), 'utf8');
        const vr = runNode('scripts/verify.js', [vOk]);
        vr.status === 0
          ? ok('verify chartLabelLayout 通过 slice 折线版')
          : bad('verify chartLabelLayout 通过 slice 折线版', `exit=${vr.status}`);
        // 把一条线的纯色换成黑色，门禁必须报「颜色与扇区色不符」。
        const breakPy = (code, args) => spawnSync(py, ['-c', code, ...args], {
          cwd: ROOT, encoding: 'utf8', timeout: 180000,
        });
        const BREAK_SL = [
          'import sys, re, zipfile',
          'src, dst = sys.argv[1], sys.argv[2]',
          'z = zipfile.ZipFile(src)',
          'x = z.read("word/document.xml").decode("utf8")',
          'i = x.find(\'name="引导线 1"\')',
          'head, tail = x[:i], x[i:]',
          'tail = re.sub(r\'(<a:srgbClr val=")[0-9A-Fa-f]{6}("/>)\', r\'\\g<1>000000\\g<2>\', tail, count=1)',
          'o = zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)',
          'for it in z.infolist():',
          '    o.writestr(it, (head + tail).encode("utf8") if it.filename == "word/document.xml" else z.read(it.filename))',
          'o.close()',
        ].join('\n');
        const slBad = path.join(tmp, 'slice_bad.docx');
        breakPy(BREAK_SL, [slcfg.output, slBad]);
        const vBad = path.join(tmp, 'vslicebad.json');
        fs.writeFileSync(vBad, JSON.stringify({
          file: slBad, assert: [{ type: 'chartLabelLayout', eq: 0 }],
        }), 'utf8');
        const vbr = runNode('scripts/verify.js', [vBad]);
        vbr.status !== 0 && /引导线颜色与拥挤扇区色不符/.test(vbr.stdout || '')
          ? ok('verify chartLabelLayout 能拦住错色单色引导线')
          : bad('verify chartLabelLayout 能拦住错色单色引导线', `exit=${vbr.status}（假阳性）`);
      }

      // 5d. 环形图固化标准：只看 c:holeSize，调用方不必显式声明
      //   粗环 (<70)  slice  — 外缘出发、逐线对应扇区纯色的可编辑折线
      //   细环 (>=70) 原生线 — 环带中线起、统一中性灰，禁止彩色 / 渐变 / 折线形状
      for (const r of [{ tag: '粗环', hole: 52 }, { tag: '细环', hole: 70 }]) {
        const fn = r.hole < 70 ? 'ring_thick' : 'ring_thin';
        const cfg = {
          source: base, output: path.join(tmp, fn + '.docx'),
          operations: [{
            op: 'chart', at: { paragraphIndex: 1 }, kind: 'doughnut',
            hole_size: r.hole, categories: leadCats,
            series: [{ name: '占比', values: leadVals }],
            rows: [['类别', '占比'], ...leadCats.map((c, i) => [c, leadVals[i]])],
            labels: { numFmt: '0.0%' },
          }],
        };
        const cp = path.join(tmp, fn + '.json');
        fs.writeFileSync(cp, JSON.stringify(cfg), 'utf8');
        const rr = runPy(cp);
        if (rr.status !== 0) {
          bad(`${r.tag} 默认标准生成`, (rr.stderr || rr.stdout || '').split('\n').slice(0, 3).join(' '));
          continue;
        }
        const rd = await DocxReader.open(cfg.output);
        let rx = '', rdoc = '';
        try {
          rx = (await rd.readText('word/charts/chart1.xml')) || '';
          rdoc = (await rd.readText('word/document.xml')) || '';
        } catch { /* */ }
        const shapes = (rdoc.match(/name="引导线 \d+"/g) || []).length;
        new RegExp(`<c:holeSize val="${r.hole}"/>`).test(rx)
          ? ok(`${r.tag} holeSize=${r.hole} 决定分流`)
          : bad(`${r.tag} holeSize 决定分流`, 'holeSize 缺失或不符');
        if (r.hole < 70) {
          /<c:showLeaderLines val="0"\/>/.test(rx) && !/<c:leaderLines>/.test(rx)
            && shapes === new Set(leadVals.map((v, i) => [v / 100, i])
              .filter(([s]) => s < 0.10).map(([, i]) => i)).size
            ? ok('粗环默认即 slice 标准（外缘逐线单色折线，无需显式声明）')
            : bad('粗环默认即 slice 标准', `show0=${/<c:showLeaderLines val="0"\/>/.test(rx)} 线=${shapes}`);
        } else {
          /<c:showLeaderLines val="1"\/>/.test(rx) && !/<a:gradFill/.test(rx)
            && /<c:leaderLines><c:spPr><a:ln w="12700" cap="rnd"><a:solidFill><a:srgbClr val="808080"\/>/.test(rx)
            && shapes === 0
            ? ok('细环默认即原生中线起 + 统一中性灰（不彩色、无折线形状）')
            : bad('细环默认即原生中线起 + 统一中性灰', `show1=${/<c:showLeaderLines val="1"\/>/.test(rx)} 形状=${shapes}`);
        }
        const vp = path.join(tmp, 'v' + fn + '.json');
        fs.writeFileSync(vp, JSON.stringify({
          file: cfg.output, assert: [{ type: 'chartLabelLayout', eq: 0 }],
        }), 'utf8');
        runNode('scripts/verify.js', [vp]).status === 0
          ? ok(`verify chartLabelLayout 通过${r.tag}标准`)
          : bad(`verify chartLabelLayout 通过${r.tag}标准`, '门禁误判');
        if (r.hole >= 70) {
          // 把统一灰换成扇区彩色，门禁必须拦下「细环彩色引导线」。
          const badPath = path.join(tmp, 'ring_thin_color.docx');
          const code = [
            'import sys, zipfile',
            'z = zipfile.ZipFile(sys.argv[1])',
            'o = zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED)',
            'for it in z.infolist():',
            '    d = z.read(it.filename)',
            '    if it.filename == "word/charts/chart1.xml":',
            '        d = d.decode().replace(\'val="808080"\', \'val="EC7063"\').encode()',
            '    o.writestr(it, d)',
            'o.close()',
          ].join('\n');
          spawnSync(py, ['-c', code, cfg.output, badPath], { cwd: ROOT, encoding: 'utf8' });
          const vbp = path.join(tmp, 'vringcolor.json');
          fs.writeFileSync(vbp, JSON.stringify({
            file: badPath, assert: [{ type: 'chartLabelLayout', eq: 0 }],
          }), 'utf8');
          const vbr = runNode('scripts/verify.js', [vbp]);
          vbr.status !== 0 && /是彩色，必须改中性灰/.test(vbr.stdout || '')
            ? ok('verify chartLabelLayout 能拦住彩色细环引导线')
            : bad('verify chartLabelLayout 能拦住彩色细环引导线', `exit=${vbr.status}（假阳性）`);
        }
      }

      // 6. 百分比缩放：71.43 + 0.00% 必须落成 0.7143，否则显示 7143.00%
      const pcfg = {
        source: base,
        output: path.join(tmp, 'pct.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'bar',
          categories: ['A', 'B'],
          series: [{ name: '占比', values: [71.43, 44.36] }],
          rows: [['类别', '占比'], ['A', 71.43], ['B', 44.36]],
          labels: { show_val: true, numFmt: '0.00%' },
          val_axis: { numFmt: '0.00%', min: 0, max: 80, majorUnit: 10 },
        }],
      };
      const pPath = path.join(tmp, 'p.json');
      fs.writeFileSync(pPath, JSON.stringify(pcfg), 'utf8');
      const pr = runPy(pPath);
      if (pr.status !== 0) {
        bad('百分比自动缩放', (pr.stderr || pr.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        const px = await (async () => {
          const d = await DocxReader.open(pcfg.output);
          try { return (await d.readText('word/charts/chart1.xml')) || ''; } catch { return ''; }
        })();
        const scaled = /<c:v>0\.7143<\/c:v>/.test(px) && !/<c:v>71\.43<\/c:v>/.test(px);
        const axisScaled = /<c:max val="0\.8"\/>/.test(px);
        scaled && axisScaled
          ? ok('百分比缩放：71.43 → 0.7143，轴 max 80 → 0.8')
          : bad('百分比缩放：71.43 → 0.7143，轴 max 80 → 0.8',
                `值=${scaled} 轴=${axisScaled}`);
        /values scaled to fractions/.test(pr.stdout || '')
          ? ok('缩放会在报告里说明，不静默改数')
          : bad('缩放会在报告里说明，不静默改数', '报告未提示');
      }

      // 6. 错误输入必须报错，而不是生成一张坏图
      const badKind = {
        source: base, output: path.join(tmp, 'bad1.docx'),
        operations: [{ op: 'chart', at: { paragraphIndex: 1 }, kind: 'histogram',
          categories: ['A'], series: [{ name: 's', values: [1] }],
          rows: [['c', 's'], ['A', 1]] }],
      };
      const bkPath = path.join(tmp, 'bad1.json');
      fs.writeFileSync(bkPath, JSON.stringify(badKind), 'utf8');
      const bk = runPy(bkPath);
      bk.status !== 0 && /unknown chart kind/.test(bk.stderr || '')
        ? ok('未知 kind 报错并列出可用值')
        : bad('未知 kind 报错并列出可用值', `exit=${bk.status}`);

      // 7. 多系列必须一色一系；填充要能半透明，否则后画的盖住先画的
      const mcfg = {
        source: base,
        output: path.join(tmp, 'multi.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'area', grouping: 'stacked',
          categories: ['A', 'B'],
          series: [{ name: 's1', values: [3, 4] }, { name: 's2', values: [2, 3] },
                   { name: 's3', values: [1, 2] }],
          rows: [['类别', 's1', 's2', 's3'], ['A', 3, 2, 1], ['B', 4, 3, 2]],
          colors: ['1F3864', '2E86DE', '85C1E9'],
          alpha: 62,
        }],
      };
      const mPath = path.join(tmp, 'multi.json');
      fs.writeFileSync(mPath, JSON.stringify(mcfg), 'utf8');
      const mr = runPy(mPath);
      if (mr.status !== 0) {
        bad('多系列一色一系', (mr.stderr || mr.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        const mx = await (async () => {
          const d = await DocxReader.open(mcfg.output);
          try { return (await d.readText('word/charts/chart1.xml')) || ''; } catch { return ''; }
        })();
        const wanted = ['1F3864', '2E86DE', '85C1E9'];
        const got = new Set([...mx.matchAll(/<a:srgbClr val="([0-9A-Fa-f]{6})"/g)]
          .map((m) => m[1].toUpperCase()).filter((c) => wanted.includes(c)));
        got.size === 3
          ? ok('多系列按系列取色（3 系列 3 色，不再全用首色）')
          : bad('多系列按系列取色（3 系列 3 色，不再全用首色）', `命中 ${got.size} 色`);
        /<a:alpha val="62000"\/>/.test(mx)
          ? ok('alpha 写入 a:alpha（填充雷达可半透明叠加）')
          : bad('alpha 写入 a:alpha（填充雷达可半透明叠加）', '未找到 alpha');
      }

      // 8. percentStacked 的缓存值与标签都必须是占比，否则轴上 0–100% 却标 1280
      const qcfg = {
        source: base,
        output: path.join(tmp, 'pstack.docx'),
        operations: [{
          op: 'chart', at: { paragraphIndex: 1 }, kind: 'bar',
          grouping: 'percentStacked', categories: ['A'],
          series: [{ name: 's1', values: [50] }, { name: 's2', values: [30] },
                   { name: 's3', values: [20] }],
          rows: [['类别', 's1', 's2', 's3'], ['A', 50, 30, 20]],
        }],
      };
      const qPath = path.join(tmp, 'pstack.json');
      fs.writeFileSync(qPath, JSON.stringify(qcfg), 'utf8');
      const qr = runPy(qPath);
      if (qr.status !== 0) {
        bad('百分比堆积归一化', (qr.stderr || qr.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        const qx = await (async () => {
          const d = await DocxReader.open(qcfg.output);
          try { return (await d.readText('word/charts/chart1.xml')) || ''; } catch { return ''; }
        })();
        const shares = /<c:v>0\.5<\/c:v>/.test(qx) && /<c:v>0\.3<\/c:v>/.test(qx)
          && /<c:v>0\.2<\/c:v>/.test(qx);
        const fmt = /formatCode="0\.0%"/.test(qx);
        shares && fmt
          ? ok('百分比堆积归一化：50/30/20 → 0.5/0.3/0.2，标签 0.0%')
          : bad('百分比堆积归一化：50/30/20 → 0.5/0.3/0.2，标签 0.0%',
                `占比=${shares} 格式=${fmt}`);
        /normalised to shares/.test(qr.stdout || '')
          ? ok('归一化会在报告里说明')
          : bad('归一化会在报告里说明', '报告未提示');
      }

      const badLen = {
        source: base, output: path.join(tmp, 'bad2.docx'),
        operations: [{ op: 'chart', at: { paragraphIndex: 1 }, kind: 'bar',
          categories: ['A', 'B'], series: [{ name: 's', values: [1] }],
          rows: [['c', 's'], ['A', 1], ['B', 2]] }],
      };
      const blPath = path.join(tmp, 'bad2.json');
      fs.writeFileSync(blPath, JSON.stringify(badLen), 'utf8');
      const bl = runPy(blPath);
      bl.status !== 0 && /every series must be as long/.test(bl.stderr || '')
        ? ok('系列长度与分类数不符时报错')
        : bad('系列长度与分类数不符时报错', `exit=${bl.status}`);

      // 9. 扩展图表族：每个 kind 落在自己的 CT_PlotArea 组里
      const C3 = ['A', 'B', 'C'];
      const V3 = [12, 28, 19];
      const plain3 = [['分类', 'S'], ['A', 12], ['B', 28], ['C', 19]];
      const xy3 = [['X', 'Y'], [1, 12], [2, 28], [3, 19]];
      const at = { afterText: '锚点1' };
      const stock3 = [['分类', '开', '高', '低'],
                      ['A', 9, 15, 8], ['B', 24, 33, 21], ['C', 16, 24, 13]];
      const ext = [
        { kind: 'scatter', group: 'scatterChart', categories: C3,
          series: [{ name: 'Y', values: V3 }], rows: xy3, xValues: [1, 2, 3] },
        { kind: 'bubble', group: 'bubbleChart', categories: C3,
          series: [{ name: 'Y', values: V3 }], rows: xy3, xValues: [1, 2, 3],
          sizes: [10, 30, 20] },
        { kind: 'stock', group: 'stockChart', categories: C3, rows: stock3,
          series: [{ name: '开', values: [9, 24, 16] },
                   { name: '高', values: [15, 33, 24] },
                   { name: '低', values: [8, 21, 13] }], upDownBars: true },
        { kind: 'ofpie', group: 'ofPieChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3, splitPos: 2 },
        { kind: 'bar3d', group: 'bar3DChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3, view3D: {} },
        { kind: 'pie3d', group: 'pie3DChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3 },
        { kind: 'line3d', group: 'line3DChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3 },
        { kind: 'area3d', group: 'area3DChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3 },
        { kind: 'surface3d', group: 'surface3DChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3 },
        { kind: 'bar', group: 'barChart', categories: C3,
          series: [{ name: '柱', values: V3 }, { name: '线', values: [8, 14, 11] }],
          rows: [['分类', '柱', '线'], ['A', 12, 8], ['B', 28, 14], ['C', 19, 11]],
          combo: { kind: 'line', series: [1] } },
        { kind: 'line', group: 'lineChart', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3,
          trendLine: { type: 'linear' }, errBars: { type: 'percentage', value: 10 } },
      ];
      const ecfg = {
        source: base, output: path.join(tmp, 'ext.docx'),
        operations: ext.map((e) => ({ op: 'chart', at, ...e })),
      };
      const ep = path.join(tmp, 'ext.json');
      fs.writeFileSync(ep, JSON.stringify(ecfg), 'utf8');
      const er = runPy(ep);
      if (er.status !== 0) {
        bad('扩展图表族一次生成 11 张', (er.stderr || er.stdout || '').split('\n').slice(0, 4).join(' '));
      } else {
        const ed = await DocxReader.open(ecfg.output);
        const readChart = async (n) => {
          try { return (await ed.readText(`word/charts/chart${n}.xml`)) || ''; } catch { return ''; }
        };
        const parts = await Promise.all(ext.map((_, i) => readChart(i + 1)));
        const wrong = ext.filter((e, i) => !parts[i].includes(`<c:${e.group}>`));
        wrong.length === 0
          ? ok('11 张扩展图各落在自己的 CT_PlotArea 组')
          : bad('11 张扩展图各落在自己的 CT_PlotArea 组',
                wrong.map((e) => e.kind).join(','));
        /<c:xVal>/.test(parts[0]) && /<c:yVal>/.test(parts[0]) &&
        !/<c:cat>/.test(parts[0])
          ? ok('XY 族用 xVal / yVal，不写 c:cat')
          : bad('XY 族用 xVal / yVal，不写 c:cat', '序列结构退化');
        /<c:bubbleSize>/.test(parts[1]) && /<c:bubbleScale val="100"\/>/.test(parts[1])
          ? ok('气泡图写 bubbleSize 与 bubbleScale')
          : bad('气泡图写 bubbleSize 与 bubbleScale', '第三维缺失');
        /<c:hiLowLines\/>/.test(parts[2]) && /<c:upDownBars>/.test(parts[2])
          ? ok('股价图高低线与涨跌柱')
          : bad('股价图高低线与涨跌柱', '连线或涨跌柱缺失');
        /<c:ofPieType val="bar"\/>/.test(parts[3]) && /<c:splitPos val="2"\/>/.test(parts[3])
          ? ok('复合条饼图 ofPieType / splitPos 生效')
          : bad('复合条饼图 ofPieType / splitPos 生效', 'ofPie 参数未写入');
        /<c:view3D>/.test(parts[4]) &&
        [4, 6, 7, 8].every((i) => /<c:serAx>/.test(parts[i])) &&
        !/<c:serAx>/.test(parts[5])
          ? ok('三维族写 view3D 与第三根 serAx（pie3d 无轴）')
          : bad('三维族写 view3D 与第三根 serAx（pie3d 无轴）', '3D 视角或系列轴缺失');
        const comboXml = parts[9];
        const barSeg = (comboXml.match(/<c:barChart>[\s\S]*?<\/c:barChart>/) || [''])[0];
        const lineSeg = (comboXml.match(/<c:lineChart>[\s\S]*?<\/c:lineChart>/) || [''])[0];
        (barSeg.match(/<c:ser>/g) || []).length === 1 &&
        (lineSeg.match(/<c:ser>/g) || []).length === 1 &&
        /<c:crosses val="max"\/>/.test(comboXml)
          ? ok('组合图主组排除次组系列并挂次坐标轴')
          : bad('组合图主组排除次组系列并挂次坐标轴',
                `bar=${(barSeg.match(/<c:ser>/g) || []).length} line=${(lineSeg.match(/<c:ser>/g) || []).length}`);
        /<c:trendlineType val="linear"\/>/.test(parts[10]) &&
        /<c:errValType val="percentage"\/>/.test(parts[10])
          ? ok('趋势线与误差线按 CT_*Ser 顺序写入')
          : bad('趋势线与误差线按 CT_*Ser 顺序写入', '分析样式缺失');
      }
      const badStock = {
        source: base, output: path.join(tmp, 'badstock.docx'),
        operations: [{ op: 'chart', at, kind: 'stock', categories: C3,
          series: [{ name: 'S', values: V3 }], rows: plain3 }],
      };
      const bsPath = path.join(tmp, 'badstock.json');
      fs.writeFileSync(bsPath, JSON.stringify(badStock), 'utf8');
      const bs = runPy(bsPath);
      bs.status !== 0 && /at least 3 series/.test(bs.stderr || '')
        ? ok('股价图少于 3 系列明确报错')
        : bad('股价图少于 3 系列明确报错', `exit=${bs.status}`);
      const vGood = path.join(tmp, 'vchart.json');
      fs.writeFileSync(vGood, JSON.stringify({
        file: ecfg.output, assert: [{ type: 'chartCount', eq: 11 }],
      }), 'utf8');
      const vg = runNode('scripts/verify.js', [vGood]);
      vg.status === 0 ? ok('verify chartCount 通过 11 张扩展图')
        : bad('verify chartCount 通过 11 张扩展图', `exit=${vg.status}`);
      const vBad = path.join(tmp, 'vchartbad.json');
      fs.writeFileSync(vBad, JSON.stringify({
        file: ecfg.output, assert: [{ type: 'chartCount', eq: 12 }],
      }), 'utf8');
      const vb = runNode('scripts/verify.js', [vBad]);
      vb.status !== 0 && /chartCount/.test(vb.stdout || '')
        ? ok('verify chartCount 能拦住图表数量不足')
        : bad('verify chartCount 能拦住图表数量不足', `exit=${vb.status}`);
    }

    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 回收站拦截时忽略 */ }
  }
}

// ---------- 10. 表内数据条契约 ----------
//
// 「比例」列那种蓝条 + 灰槽 + 百分比，必须是可编辑矢量形状，不能是位图；
// 占比必须由 小计/总计 推导，不能写死；条长必须随数值变化，不能所有行一样。
// 只有读真实产出的 document.xml 才能拦住这三类退化。

group('表内数据条契约');

{
  const py = findPython();
  if (!py) {
    ok('表内数据条契约跳过（未找到 python，pro/ 为可选工具链）');
  } else {
    const os = await import('node:os');
    const { g: DocxReader } = await import('../scripts/_shared/xml-utils.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-databar-'));
    const runNode = (entry, args) =>
      spawnSync(process.execPath, [path.join(ROOT, entry), ...args], {
        cwd: ROOT, encoding: 'utf8', timeout: 180000,
      });
    const runPy = (cfg) =>
      spawnSync(py, [path.join(ROOT, 'scripts/extend/extend.py'), cfg], {
        cwd: ROOT, encoding: 'utf8', timeout: 180000,
      });
    const readDoc = async (file) => {
      const d = await DocxReader.open(file);
      try { return (await d.readText('word/document.xml')) || ''; } catch { return ''; }
    };

    const base = path.join(tmp, 'base.docx');
    const mkCfg = path.join(tmp, 'mk.json');
    fs.writeFileSync(mkCfg, JSON.stringify({
      output: base,
      styles: [{ id: 'BodyText', name: 'Body Text', fontCJK: '宋体', size: 12 }],
    }), 'utf8');
    const mk = runNode('scripts/apply.js', [mkCfg]);
    if (mk.status !== 0) {
      bad('数据条 fixture 生成', (mk.stderr || '').split('\n').slice(0, 3).join(' '));
    } else {
      const cfg = {
        source: base,
        output: path.join(tmp, 'db.docx'),
        operations: [{
          op: 'dataBarTable', at: { paragraphIndex: 0 },
          caption: '表 1：了解程度分布', spanTitle: '了解程度',
          columns: ['选项', '小计', '比例'],
          rows: [['完全不了解', 13], ['听说过', 34], ['了解一点', 41],
                 ['比较了解', 32], ['非常了解', 13]],
          total: 133, totalLabel: '本题有效填写人次',
        }],
      };
      const cfgPath = path.join(tmp, 'db.json');
      fs.writeFileSync(cfgPath, JSON.stringify(cfg), 'utf8');
      const r = runPy(cfgPath);
      if (r.status !== 0) {
        bad('dataBarTable 整表生成', (r.stderr || r.stdout || '').split('\n').slice(0, 3).join(' '));
      } else {
        const x = await readDoc(cfg.output);
        /<wpc:wpc/.test(x) && /wordprocessingCanvas/.test(x)
          ? ok('数据条是内联画布（不是位图）')
          : bad('数据条是内联画布（不是位图）', '未找到 wpc:wpc');
        (x.match(/<wps:wsp>/g) || []).length >= 15
          ? ok('每行由可编辑 wps:wsp 形状组成')
          : bad('每行由可编辑 wps:wsp 形状组成',
                `形状数=${(x.match(/<wps:wsp>/g) || []).length}`);
        /<a:gd name="adj" fmla="val 50000"\/>/.test(x)
          ? ok('灰槽为胶囊形（roundRect adj=50000）')
          : bad('灰槽为胶囊形（roundRect adj=50000）', '未找到 adj');
        /29A4FA/.test(x) && /E3E4E6/.test(x)
          ? ok('配色按标定值写入（蓝 29A4FA / 灰 E3E4E6）')
          : bad('配色按标定值写入（蓝 29A4FA / 灰 E3E4E6）', '配色缺失');
        /9\.77%/.test(x) && /30\.83%/.test(x) && /25\.56%/.test(x)
          ? ok('占比由 小计/133 动态推导')
          : bad('占比由 小计/133 动态推导', '标签缺失或写死');
        /<w:gridSpan w:val="3"\/>/.test(x) && /<w:trHeight w:val="408" w:hRule="exact"\/>/.test(x)
          ? ok('跨列标题行与固定行高写入')
          : bad('跨列标题行与固定行高写入', '表格骨架不符');
        const sameLine = /<w:p>(?:(?!<\/w:p>)[\s\S])*?<w:drawing>(?:(?!<\/w:p>)[\s\S])*?9\.77%/.test(x);
        sameLine
          ? ok('条与数字在同一段落（数字不折行）')
          : bad('条与数字在同一段落（数字不折行）', '数字被挤到下一行');
        const ext = [...x.matchAll(/<a:ext cx="(\d+)" cy="(\d+)"\/>/g)]
          .filter((m) => Math.abs(Number(m[2]) - 122400) < 2000)
          .map((m) => Number(m[1]));
        new Set(ext).size >= 4
          ? ok('条长随占比变化（5 行宽度各不相同）')
          : bad('条长随占比变化（5 行宽度各不相同）', `不同宽度=${new Set(ext).size}`);

        // dataBar 列模式：给已有表格重新填一次，仍应是形状而非图片
        const cfg2 = {
          source: cfg.output,
          output: path.join(tmp, 'db2.docx'),
          operations: [{
            op: 'dataBar', at: { tableIndex: 0, column: 2 },
            headerRows: 2, rows: [2, 3, 4, 5, 6], valueColumn: 1, total: 133,
          }],
        };
        const p2 = path.join(tmp, 'db2.json');
        fs.writeFileSync(p2, JSON.stringify(cfg2), 'utf8');
        const r2 = runPy(p2);
        const x2 = r2.status === 0 ? await readDoc(cfg2.output) : '';
        r2.status === 0 && /<wpc:wpc/.test(x2) && /9\.77%/.test(x2)
          ? ok('dataBar 列模式可替换已有表格的数据条')
          : bad('dataBar 列模式可替换已有表格的数据条',
                `exit=${r2.status}`);
        (x2.match(/<w:trHeight w:val="408" w:hRule="exact"\/>/g) || []).length >= 8
          ? ok('整表行高统一（避免 WPS 把末行条挤到下一行）')
          : bad('整表行高统一（避免 WPS 把末行条挤到下一行）',
                `固定行高行数=${(x2.match(/<w:trHeight w:val="408" w:hRule="exact"\/>/g) || []).length}`);
      }

      const badCfg = {
        source: base, output: path.join(tmp, 'bad.docx'),
        operations: [{
          op: 'dataBarTable', at: { paragraphIndex: 0 },
          columns: ['选项', '小计', '比例'], rows: [['甲', 1]], total: 0,
        }],
      };
      const bp = path.join(tmp, 'bad.json');
      fs.writeFileSync(bp, JSON.stringify(badCfg), 'utf8');
      const br = runPy(bp);
      br.status !== 0 && /total must be positive/.test(br.stderr || '')
        ? ok('分母为 0 时明确报错')
        : bad('分母为 0 时明确报错', `exit=${br.status}`);

      // 版式重约束契约：把一份标准表破坏成「等宽列 + atLeast 行高 +
      // 无 vAlign + 继承段距 + 大边距」，dataBar 必须一次性恢复整套几何。
      const runPyCode = (code, args) =>
        spawnSync(py, ['-c', code, ...args], {
          cwd: ROOT, encoding: 'utf8', timeout: 180000,
        });
      const BREAK = [
        'import sys, re, zipfile',
        'src, dst = sys.argv[1], sys.argv[2]',
        'z = zipfile.ZipFile(src)',
        'x = z.read("word/document.xml").decode("utf8")',
        'x = re.sub(r"<w:gridCol w:w=\\"\\d+\\"/>", "<w:gridCol w:w=\\"2948\\"/>", x)',
        'x = x.replace(\'<w:vAlign w:val="center"/>\', "")',
        'x = x.replace(\'<w:trHeight w:val="408" w:hRule="exact"/>\', \'<w:trHeight w:val="620" w:hRule="atLeast"/>\')',
        'x = x.replace(\'w:before="0" w:after="0" w:line="240"\', \'w:before="120" w:after="120" w:line="360"\')',
        'x = x.replace(\'<w:left w:w="108" w:type="dxa"/>\', \'<w:left w:w="240" w:type="dxa"/>\')',
        'x = x.replace(\'<w:right w:w="108" w:type="dxa"/>\', \'<w:right w:w="240" w:type="dxa"/>\')',
        'o = zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)',
        'for it in z.infolist():',
        '    d = x.encode("utf8") if it.filename == "word/document.xml" else z.read(it.filename)',
        '    o.writestr(it, d)',
        'o.close()',
      ].join('\n');
      const broken = path.join(tmp, 'broken.docx');
      const brk = runPyCode(BREAK, [cfg.output, broken]);
      const cfg3 = {
        source: broken, output: path.join(tmp, 'restored.docx'),
        operations: [{
          op: 'dataBar', at: { tableIndex: 0, column: 2 },
          headerRows: 2, rows: [2, 3, 4, 5, 6], valueColumn: 1, total: 133,
        }],
      };
      const p3 = path.join(tmp, 'restore.json');
      fs.writeFileSync(p3, JSON.stringify(cfg3), 'utf8');
      const r3 = runPy(p3);
      const x3 = r3.status === 0 ? await readDoc(cfg3.output) : '';
      brk.status === 0 && r3.status === 0
        ? ok('版式重约束可在被破坏的表格上执行')
        : bad('版式重约束可在被破坏的表格上执行',
              `break=${brk.status} restore=${r3.status}`);
      /<w:tblGrid><w:gridCol w:w="4422"\/><w:gridCol w:w="1236"\/><w:gridCol w:w="3186"\/><\/w:tblGrid>/.test(x3)
        ? ok('列宽重约束为 4422/1236/3186（不再等宽）')
        : bad('列宽重约束为 4422/1236/3186（不再等宽）', 'tblGrid 未按标准恢复');
      /<w:tblW w:w="8844" w:type="dxa"\/>/.test(x3) &&
       (x3.match(/<w:tcW w:w="4422" w:type="dxa"\/>/g) || []).length >= 5
        ? ok('tblW 与 tcW 同网格一致')
        : bad('tblW 与 tcW 同网格一致', '表宽或单元格宽不符');
      (x3.match(/<w:trHeight w:val="408" w:hRule="exact"\/>/g) || []).length === 8 &&
       !/w:hRule="atLeast"/.test(x3)
        ? ok('全表行高恢复为 408/exact')
        : bad('全表行高恢复为 408/exact', '仍有非标准行高');
      (x3.match(/<w:vAlign w:val="center"\/>/g) || []).length >= 22
        ? ok('每个单元格强制垂直居中')
        : bad('每个单元格强制垂直居中',
              `vAlign 数=${(x3.match(/<w:vAlign w:val="center"\/>/g) || []).length}`);
      /<w:tblCellMar><w:top w:w="0" w:type="dxa"\/><w:left w:w="108" w:type="dxa"\/><w:bottom w:w="0" w:type="dxa"\/><w:right w:w="108" w:type="dxa"\/><\/w:tblCellMar>/.test(x3)
        ? ok('单元格边距恢复为 0/108/0/108')
        : bad('单元格边距恢复为 0/108/0/108', 'tblCellMar 不符');
      !/w:before="120" w:after="120"/.test(x3) &&
       (x3.match(/w:before="0" w:after="0" w:line="240" w:lineRule="auto"/g) || []).length >= 22
        ? ok('单元格段落间距归零且单倍行距')
        : bad('单元格段落间距归零且单倍行距', '继承段距未被清除');
      /<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"\/>/.test(x3)
        ? ok('表头/合计行补齐底纹')
        : bad('表头/合计行补齐底纹', 'shd 缺失');
      // Run 级垂直居中：内联画布基线校正 + 字号归一 + 显式列对齐
      (x3.match(/<w:rPr><w:position w:val="-2"\/><\/w:rPr><w:drawing>/g) || []).length === 5
        ? ok('每个画布 run 都有 -1pt 基线校正')
        : bad('每个画布 run 都有 -1pt 基线校正',
              `position 数=${(x3.match(/<w:position w:val="-2"\/>/g) || []).length}`);
      !/<w:r><w:t[ >]/.test(x3) &&
       (x3.match(/<w:sz w:val="21"\/>/g) || []).length >= 20
        ? ok('已有表格文字 run 归一为 10.5pt')
        : bad('已有表格文字 run 归一为 10.5pt', '仍有裸 run 或字号不统一');
      (x3.match(/<w:pPr>[\s\S]*?<\/w:pPr>/g) || [])
        .every((p) => /<w:jc w:val="(?:left|center)"\/>/.test(p))
        ? ok('每个单元格段落都有显式列对齐')
        : bad('每个单元格段落都有显式列对齐', 'jc 缺失');

      // layout=keep 必须保留原表几何（显式逃生口）
      const cfg4 = { ...cfg3, output: path.join(tmp, 'kept.docx'),
                     operations: [{ ...cfg3.operations[0], layout: 'keep' }] };
      const p4 = path.join(tmp, 'keep.json');
      fs.writeFileSync(p4, JSON.stringify(cfg4), 'utf8');
      const r4 = runPy(p4);
      const x4 = r4.status === 0 ? await readDoc(cfg4.output) : '';
      r4.status === 0 && (x4.match(/<w:gridCol w:w="2948"\/>/g) || []).length === 3 &&
       !/<w:vAlign w:val="center"\/>/.test(x4)
        ? ok('layout=keep 保留原表几何')
        : bad('layout=keep 保留原表几何', `exit=${r4.status}`);

      // spanTitle 补标题行后 rows 索引自动后移，条仍落在数据行
      const plain = {
        source: base, output: path.join(tmp, 'plain.docx'),
        operations: [{
          op: 'dataBarTable', at: { paragraphIndex: 0 },
          columns: ['选项', '小计', '比例'],
          rows: [['完全不了解', 13], ['听说过', 34], ['了解一点', 41],
                 ['比较了解', 32], ['非常了解', 13]],
          total: 133, totalLabel: '本题有效填写人次',
        }],
      };
      const pp = path.join(tmp, 'plain.json');
      fs.writeFileSync(pp, JSON.stringify(plain), 'utf8');
      const rp = runPy(pp);
      const titled = {
        source: plain.output, output: path.join(tmp, 'titled.docx'),
        operations: [{
          op: 'dataBar', at: { tableIndex: 0, column: 2 },
          headerRows: 1, rows: [1, 2, 3, 4, 5], valueColumn: 1,
          total: 133, spanTitle: '了解程度',
        }],
      };
      const pt = path.join(tmp, 'titled.json');
      fs.writeFileSync(pt, JSON.stringify(titled), 'utf8');
      const rt = rp.status === 0 ? runPy(pt) : { status: -1 };
      const xt = rt.status === 0 ? await readDoc(titled.output) : '';
      const titleTr = (xt.match(/<w:tr>[\s\S]*?<w:tr>/) || [''])[0];
      rp.status === 0 && rt.status === 0 &&
       (xt.match(/<w:trHeight w:val="408" w:hRule="exact"\/>/g) || []).length === 8 &&
       /<w:gridSpan w:val="3"\/>/.test(titleTr) && /了解程度/.test(titleTr) &&
       (xt.match(/<wpc:wpc>/g) || []).length === 5
        ? ok('spanTitle 补标题行且数据条行索引自动 +1')
        : bad('spanTitle 补标题行且数据条行索引自动 +1',
              `exit=${rt.status} bars=${(xt.match(/<wpc:wpc>/g) || []).length}`);

      // 交付门禁：dataBarLayout 断言必须真的能判对错。
      const vGood = path.join(tmp, 'vlayout.json');
      fs.writeFileSync(vGood, JSON.stringify({
        file: cfg3.output, assert: [{ type: 'dataBarLayout' }],
      }), 'utf8');
      const vg = runNode('scripts/verify.js', [vGood]);
      vg.status === 0
        ? ok('verify dataBarLayout 通过标准表格')
        : bad('verify dataBarLayout 通过标准表格',
              (vg.stdout || '').split('\n').filter((l) => /FAIL|不符/.test(l)).slice(0, 2).join(' '));
      const vBadLayout = path.join(tmp, 'vlayoutbad.json');
      fs.writeFileSync(vBadLayout, JSON.stringify({
        file: broken, assert: [{ type: 'dataBarLayout' }],
      }), 'utf8');
      const vbl = runNode('scripts/verify.js', [vBadLayout]);
      vbl.status !== 0 && /tblGrid|垂直居中|行高/.test(vbl.stdout || '')
        ? ok('verify dataBarLayout 能拦住等宽列与偏移')
        : bad('verify dataBarLayout 能拦住等宽列与偏移',
              `exit=${vbl.status}（假阳性）`);
      // 只破坏 run 级居中（画布基线 / 字号 / jc），几何仍正确，也必须拦住
      const NUDGE = [
        'import sys, zipfile',
        'src, dst = sys.argv[1], sys.argv[2]',
        'z = zipfile.ZipFile(src)',
        'x = z.read("word/document.xml").decode("utf8")',
        'x = x.replace(\'<w:rPr><w:position w:val="-2"/></w:rPr>\', "")',
        'o = zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)',
        'for it in z.infolist():',
        '    d = x.encode("utf8") if it.filename == "word/document.xml" else z.read(it.filename)',
        '    o.writestr(it, d)',
        'o.close()',
      ].join('\n');
      const nudged = path.join(tmp, 'nudged.docx');
      runPyCode(NUDGE, [cfg3.output, nudged]);
      const vBadRun = path.join(tmp, 'vlayoutrun.json');
      fs.writeFileSync(vBadRun, JSON.stringify({
        file: nudged, assert: [{ type: 'dataBarLayout' }],
      }), 'utf8');
      const vbr = runNode('scripts/verify.js', [vBadRun]);
      vbr.status !== 0 && /画布基线校正/.test(vbr.stdout || '')
        ? ok('verify dataBarLayout 能拦住画布基线偏移')
        : bad('verify dataBarLayout 能拦住画布基线偏移',
              `exit=${vbr.status}（假阳性）`);
    }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 回收站拦截时忽略 */ }
  }
}

// ---------- 9. 手改保护契约（live-doc guard） ----------
//
// 已交付文档属于用户：apply 绝不能默认覆盖已有 output；用户手改必须能检出并
// 逐段报告。这些只能靠真实读写断言：造文档 → 模拟手改（含表格单元格）→
// 用旧配置重生成 → 原文件字节不变 + 写 v2 + 列出 diff → --overwrite 备份后替换。

group('手改保护契约（live-doc guard）');

{
  const os = await import('node:os');
  const crypto = await import('node:crypto');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-guard-'));
  const stateDir = path.join(tmp, 'state');
  const env = { ...process.env, DOCX_MASTER_STATE_DIR: stateDir };
  const run = (entry, args) => spawnSync(process.execPath, [path.join(ROOT, entry), ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, env,
  });
  const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

  const out = path.join(tmp, 'doc.docx');
  const cfgPath = path.join(tmp, 'cfg.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    output: out,
    styles: [{ id: 'BodyText', name: 'Body Text', fontCJK: '宋体', size: 12 }],
    edits: [
      { op: 'insert-after', at: { type: 'paragraph', index: 1 }, content: [
        { type: 'table', rows: [['单元A', '单元B'], ['单元C', '单元D']] },
      ] },
      { op: 'replace', at: { type: 'paragraph', index: 1 }, with: [
        { type: 'paragraph', styleId: 'BodyText', text: '第一段 Hello' },
        { type: 'paragraph', styleId: 'BodyText', text: '第二段 World' },
      ] },
    ],
  }), 'utf8');

  const mk = run('scripts/apply.js', [cfgPath]);
  mk.status === 0 && fs.existsSync(out)
    ? ok('守卫 fixture 生成（含表格）')
    : bad('守卫 fixture 生成', (mk.stderr || mk.stdout || '').split('\n').slice(0, 3).join(' '));

  const c0 = run('scripts/check_updates.js', [out]);
  c0.status === 0 && /UNCHANGED/.test(c0.stdout || '')
    ? ok('check_updates：刚写入的文件 = UNCHANGED（exit 0）')
    : bad('check_updates：UNCHANGED', `exit=${c0.status} ${(c0.stdout || c0.stderr || '').slice(0, 160)}`);

  // 模拟用户在 Word/WPS 手改：替换正文一处 + 表格单元格一处，再覆盖原文件
  const edited = path.join(tmp, 'edited.docx');
  const rt = run('scripts/replace_text.js', [out, '--pattern', 'World', '--replacement', 'World! 手改补充', '--out', edited]);
  if (rt.status === 0) {
    const rt2 = run('scripts/replace_text.js', [edited, '--pattern', '单元C', '--replacement', '单元C改', '--out', edited + '.2']);
    if (rt2.status === 0) fs.copyFileSync(edited + '.2', out); else bad('手改 fixture 生成（表格）', (rt2.stderr || rt2.stdout || '').slice(0, 160));
  } else bad('手改 fixture 生成', (rt.stderr || rt.stdout || '').slice(0, 160));

  const c1 = run('scripts/check_updates.js', [out]);
  c1.status === 1 && /MODIFIED/.test(c1.stdout || '') && /手改补充/.test(c1.stdout || '') && /单元C改/.test(c1.stdout || '')
    ? ok('check_updates：手改被检出（正文 + 表格单元格，MODIFIED，exit 1）')
    : bad('check_updates：手改被检出', `exit=${c1.status} ${(c1.stdout || '').slice(0, 240)}`);

  // 用旧配置重生成到同一 output：不得覆盖，应写 doc.v2.docx，原文件字节不变
  const before = sha(out);
  const r2 = run('scripts/apply.js', [cfgPath]);
  const v2 = path.join(tmp, 'doc.v2.docx');
  r2.status === 0 && sha(out) === before && fs.existsSync(v2)
    ? ok('apply 不覆盖已有 output：原文件字节不变，写 doc.v2.docx')
    : bad('apply 不覆盖已有 output', `exit=${r2.status} 原文件变=${sha(out) !== before} v2存在=${fs.existsSync(v2)}`);
  /overwrite-guard/.test((r2.stderr || '') + (r2.stdout || ''))
    ? ok('apply 报告手改差异（overwrite-guard）')
    : bad('apply 报告手改差异', (r2.stderr || '').slice(0, 120));

  // 锁文件存在时 --overwrite 必须拒绝
  const lock = path.join(tmp, '~$' + path.basename(out));
  fs.writeFileSync(lock, 'lock', 'utf8');
  const rl = run('scripts/apply.js', ['--overwrite', cfgPath]);
  rl.status !== 0 && /Cannot overwrite/.test((rl.stderr || '') + (rl.stdout || ''))
    ? ok('--overwrite 遇 Word/WPS 锁文件拒绝覆盖（非 0 退出）')
    : bad('--overwrite 遇锁文件拒绝', `exit=${rl.status}`);
  fs.rmSync(lock, { force: true });

  // --overwrite 必须备份后替换，并刷新基线
  const r3 = run('scripts/apply.js', ['--overwrite', cfgPath]);
  const baks = fs.readdirSync(tmp).filter((f) => /^doc\.bak-.*\.docx$/.test(f));
  r3.status === 0 && baks.length === 1 && sha(out) !== before
    ? ok('--overwrite：先备份 doc.bak-<ts>.docx，再替换并刷新基线')
    : bad('--overwrite：备份后替换', `exit=${r3.status} baks=${baks.length}`);
  const c2 = run('scripts/check_updates.js', [out]);
  c2.status === 0 && /UNCHANGED/.test(c2.stdout || '')
    ? ok('--overwrite 后基线刷新（check_updates = UNCHANGED）')
    : bad('--overwrite 后基线刷新', `exit=${c2.status}`);

  // 无基线文件：无法判定手改 → exit 3
  const stranger = path.join(tmp, 'stranger.docx');
  fs.copyFileSync(out, stranger);
  const c3 = run('scripts/check_updates.js', [stranger]);
  c3.status === 3 && /NO BASELINE/.test(c3.stdout || '')
    ? ok('check_updates：无基线文件 = NO BASELINE（exit 3）')
    : bad('check_updates：无基线文件', `exit=${c3.status}`);

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 回收站拦截时忽略 */ }
}

// ---------- 汇总 ----------

const total = pass + failures.length;
console.log(`\n${C.bold}${failures.length ? C.bad : C.ok}${failures.length ? 'FAIL' : 'PASS'}${C.off}  ${total - failures.length}/${total} 通过`);
if (failures.length) {
  console.log(`\n${C.bad}失败项：${C.off}`);
  failures.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
}
process.exit(failures.length ? 1 : 0);
