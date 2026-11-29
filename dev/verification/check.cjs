const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

const blocks = new Set(['presentation','application','ai','integration','business']);
const source = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const test = /\.(?:test|spec)\.[^.]+$/;
const dev = p => p.startsWith('dev/verification/') || p.startsWith('.github/');
const normalize = p => p.split(path.sep).join('/');

function check(root, tracked, map) {
  const errors = [], notes = [], owners = new Map(), ids = new Set();
  const actual = new Set(tracked.filter(p => source.test(p) && !test.test(p) && !dev(p)));
  const unadopted = new Set(map.unadoptedPaths || []);
  if (map.schema !== 1) errors.push('Unknown feature map schema');
  for (const f of map.features) {
    if (!f.id || ids.has(f.id) || !blocks.has(f.block) ||
        !['candidate','active','quarantined','not-implemented'].includes(f.status) || !f.evidence)
      errors.push('Invalid feature: ' + f.id);
    ids.add(f.id);
    const roots = f.roots || [];
    const ownedPaths = [...new Set([...f.paths,...[...actual].filter(p=>roots.some(prefix=>prefix.endsWith('/') && p.startsWith(prefix)))])];
    if (roots.some(prefix=>typeof prefix !== 'string' || !prefix.endsWith('/') || prefix.startsWith('/') || prefix.split('/').includes('..'))) errors.push('Invalid ownership directory: ' + f.id);
    if ((f.status === 'not-implemented') !== (ownedPaths.length === 0))
      errors.push('Feature paths/status mismatch: ' + f.id);
    for (const p of ownedPaths) {
      if (owners.has(p)) errors.push('Duplicate owner: ' + p);
      if (!actual.has(p)) errors.push('Mapped source absent: ' + p);
      if (unadopted.has(p)) errors.push('Adopted and unadopted overlap: ' + p);
      owners.set(p, f);
    }
  }
  for (const p of actual) if (!owners.has(p) && !unadopted.has(p)) errors.push('Unmapped source: ' + p);
  const publicPaths = new Set(map.publicInterfaces);
  for (const p of publicPaths) {
    if (!owners.has(p) || owners.get(p).status === 'quarantined')
      errors.push('Invalid public interface: ' + p);
  }
  const edges = new Set();
  for (const c of map.connections) {
    if (!owners.has(c.from) || !publicPaths.has(c.to) ||
        owners.get(c.from)?.block === owners.get(c.to)?.block || !c.reason?.trim())
      errors.push('Invalid cross-block contract: ' + c.from + ' -> ' + c.to);
    const edge = c.from + '\0' + c.to;
    if (edges.has(edge)) errors.push('Duplicate contract: ' + c.from + ' -> ' + c.to);
    edges.add(edge);
  }
  let opts = {moduleResolution: ts.ModuleResolutionKind.Node10, allowJs:true};
  const config = path.join(root, 'tsconfig.json');
  if (fs.existsSync(config)) {
    const read = ts.readConfigFile(config, ts.sys.readFile);
    if (read.error) errors.push('Cannot read root tsconfig');
    else {
      const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
      if (parsed.errors.length) errors.push('Cannot parse root tsconfig: ' +
        parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
      opts = {...opts,...parsed.options};
    }
  }
  for (const p of actual) {
    const f = owners.get(p);
    if (!f || unadopted.has(p)) continue;
    const abs = path.join(root,p);
    const ast = ts.createSourceFile(abs, fs.readFileSync(abs,'utf8'),ts.ScriptTarget.Latest,true);
    function inspect(spec) {
      if (!spec || !ts.isStringLiteralLike(spec)) {
        notes.push('Review computed import: ' + p);
        return;
      }
      const s = spec.text;
      const resolved = ts.resolveModuleName(s,abs,opts,ts.sys).resolvedModule?.resolvedFileName;
      if (!resolved) {
        if (s.startsWith('.') || s.startsWith('/') || s.startsWith('@/'))
          errors.push('Unresolved local import: ' + p + ' -> ' + s);
        else notes.push('External/unresolved dependency (verify in build): ' + p + ' -> ' + s);
        return;
      }
      const q = normalize(path.relative(root,resolved));
      if (q.startsWith('../') || q.split('/').includes('node_modules')) return;
      if (dev(q) || test.test(q)) {errors.push('Runtime imports verification/test code: ' + p + ' -> ' + q); return;}
      if (unadopted.has(q)) {errors.push('Unadopted source used: ' + p + ' -> ' + q); return;}
      const target = owners.get(q);
      if (!target) {
        if (source.test(q)) errors.push('Unmapped local dependency: ' + p + ' -> ' + q);
        return;
      }
      if (f.status !== 'quarantined' && target.status === 'quarantined')
        errors.push('Quarantined source used: ' + p + ' -> ' + q);
      if (f.block !== target.block && !edges.has(p+'\0'+q))
        errors.push('Cross-block import without public contract: ' + p + ' -> ' + q);
    }
    function walk(n) {
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
        if (n.moduleSpecifier) inspect(n.moduleSpecifier);
      } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
        inspect(n.moduleReference.expression);
      } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) {
        inspect(n.argument.literal);
      } else if (ts.isCallExpression(n) &&
                 (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
                  (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
        inspect(n.arguments[0]);
      }
      ts.forEachChild(n,walk);
    }
    walk(ast);
  }
  return {errors,notes:[...new Set(notes)],count:[...actual].filter(p=>owners.has(p) && !unadopted.has(p)).length,unadoptedCount:[...actual].filter(p=>unadopted.has(p)).length};
}
if (require.main === module) {
  const root = execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();
  const tracked = execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  const map = JSON.parse(fs.readFileSync(path.join(root,'dev/verification/feature-map.json'),'utf8'));
  const result = check(root,tracked,map);
  for (const n of result.notes) console.log('REVIEW: '+n);
  for (const e of result.errors) console.error(e);
  console.log('Adopted source files checked: '+result.count);
  console.log('Unadopted source files inventoried, not tested: '+result.unadoptedCount);
  if (result.errors.length) process.exitCode=1;
}
module.exports = {check};
