const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

const blocks = new Set(['presentation','application','ai','integration','business']);
const source = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const test = /\.(?:test|spec)\.[^.]+$/;
const dev = p => p.startsWith('dev/verification/') || p.startsWith('.github/') || p.startsWith('.codex/') || p.startsWith('.agents/');
const normalize = p => p.split(path.sep).join('/');

function check(root, tracked, map) {
  const errors = [], notes = [], owners = new Map(), ids = new Set();
  const trackedPaths = new Set(tracked);
  const actual = new Set(tracked.filter(p => source.test(p) && !test.test(p) && !dev(p)));
  const excluded = new Set(map.excludedPaths || []);
  if (map.schema !== 1) errors.push('Unknown feature map schema');
  const claims=[];
  for (const f of map.features) {
    if (!f.id || ids.has(f.id) || !blocks.has(f.block) ||
        !['active','not-implemented'].includes(f.status) || !f.evidence)
      errors.push('Invalid feature: ' + f.id);
    ids.add(f.id);
    const roots = f.roots || [];
    for(const prefix of roots){if(typeof prefix!=='string')continue;for(const prior of claims)if(prefix.startsWith(prior.prefix)||prior.prefix.startsWith(prefix))errors.push('Overlapping ownership directories: '+prior.id+' '+prior.prefix+' -> '+f.id+' '+prefix);claims.push({prefix,id:f.id});}
    const ownedPaths = [...new Set([...f.paths,...[...actual].filter(p=>roots.some(prefix=>prefix.endsWith('/') && p.startsWith(prefix)))])];
    if (roots.some(prefix=>typeof prefix !== 'string' || !prefix.endsWith('/') || prefix.startsWith('/') || prefix.split('/').includes('..'))) errors.push('Invalid ownership directory: ' + f.id);
    if ((f.status === 'not-implemented') !== (ownedPaths.length === 0))
      errors.push('Feature paths/status mismatch: ' + f.id);
    for (const p of ownedPaths) {
      if (owners.has(p)) errors.push('Duplicate owner: ' + p);
      if (!actual.has(p)) errors.push('Mapped source absent: ' + p);
      if (excluded.has(p)) errors.push('Adopted and excluded overlap: ' + p);
      owners.set(p, f);
    }
  }
  for (const p of actual) if (!owners.has(p) && !excluded.has(p)) errors.push('Unmapped source: ' + p);
  const publicPaths = new Set(map.publicInterfaces);
  for (const p of publicPaths) {
    if (!owners.has(p))
      errors.push('Invalid public interface: ' + p);
  }
  const edges = new Set();
  for (const c of map.connections) {
    if (!blocks.has(c.from) || !publicPaths.has(c.to) ||
        c.from === owners.get(c.to)?.block || !['reason','inputs','outputs','identity','errors','replacementImpact'].every(k=>typeof c[k]==='string' && c[k].trim()))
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
      if (parsed.errors.filter(d=>d.code!==18003).length) errors.push('Cannot parse root tsconfig: ' +
        parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
      opts = {...opts,...parsed.options};
    }
  }
  for (const p of actual) {
    const f = owners.get(p);
    if (!f || excluded.has(p)) continue;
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
        // CSS is resolved by the bundler and has no TypeScript module declaration.
        if (/^\.\.?\//.test(s) && s.endsWith('.css')) {
          const css = normalize(path.relative(root, path.resolve(path.dirname(abs), s)));
          if (trackedPaths.has(css) && !dev(css) && !test.test(css)) return;
        }
        if (s.startsWith('.') || s.startsWith('/') || s.startsWith('@/'))
          errors.push('Unresolved local import: ' + p + ' -> ' + s);
        else notes.push('External/unresolved dependency (verify in build): ' + p + ' -> ' + s);
        return;
      }
      const q = normalize(path.relative(root,resolved));
      if (q.startsWith('../') || q.split('/').includes('node_modules')) return;
      if (dev(q) || test.test(q)) {errors.push('Runtime imports verification/test code: ' + p + ' -> ' + q); return;}
      if (excluded.has(q)) {errors.push('Excluded source used: ' + p + ' -> ' + q); return;}
      const target = owners.get(q);
      if (!target) {
        if (source.test(q)) errors.push('Unmapped local dependency: ' + p + ' -> ' + q);
        return;
      }
      if (f.block !== target.block && !edges.has(f.block+'\0'+q))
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
  return {errors,notes:[...new Set(notes)],count:[...actual].filter(p=>owners.has(p) && !excluded.has(p)).length,excludedCount:[...actual].filter(p=>excluded.has(p)).length};
}
if (require.main === module) {
  const root = execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();
  const tracked = execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean).filter(p=>fs.existsSync(path.join(root,p)));
  const map = JSON.parse(fs.readFileSync(path.join(root,'dev/verification/feature-map.json'),'utf8'));
  const result = check(root,tracked,map);
  for (const n of result.notes) console.log('REVIEW: '+n);
  for (const e of result.errors) console.error(e);
  console.log('Application source files checked: '+result.count);
  console.log('Non-application source files inventoried, not tested: '+result.excludedCount);
  if (result.errors.length) process.exitCode=1;
}
module.exports = {check};
