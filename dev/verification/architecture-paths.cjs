// Shared scope for both repository-owned architecture checks. A directory name is not proof of a test.
const source=/\.(?:[cm]?[jt]s|[jt]sx)$/;
const pageExtension=/\.(?:[cm]?[jt]s|[jt]sx|mdx)$/;
function frameworkEntrypoint(p){
  if(!pageExtension.test(p))return null;
  if(/^(?:src\/)?pages\//.test(p))return 'pages-router';
  const app=/^(?:src\/)?app\/(?:.*\/)?([^/]+)\.[^.]+$/.exec(p);
  if(app&&/^(?:page|route|layout|template|default|error|global-error|loading|not-found|forbidden|unauthorized|robots|sitemap|manifest|icon|apple-icon|opengraph-image|twitter-image)$/.test(app[1]))return 'app-router:'+app[1];
  if(/^(?:src\/)?(?:middleware|proxy|instrumentation|instrumentation-client)\.[^.]+$/.test(p))return 'framework-hook';
  return null;
}
const development=p=>/^(?:dev\/verification\/|\.codex\/|\.agents\/|\.claude\/|\.cursor\/|\.historical\/)/.test(p)||['AGENTS.md','CLAUDE.md','DEVELOPMENT.md','.github/pull_request_template.md','.github/workflows/development-verification.yml'].includes(p);
// Explicit root-only test/fixture locations or named test source; never hide a framework-discovered entrypoint.
const testArtifact=p=>!frameworkEntrypoint(p)&&(/^(?:test|tests|__tests__|fixtures)\//.test(p)||/\.(?:test|spec)\.[^.]+$/.test(p));
module.exports={source,development,testArtifact,frameworkEntrypoint};
