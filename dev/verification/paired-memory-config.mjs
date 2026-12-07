// Evaluator-only variant isolation, never imported by product code.
export const peerNames = new Set(["ask_coworker","coworker_result"]);
export function configurePairedMemory(managed, arm, allowedMcp, log=()=>{}) {
  if (!["custom","default"].includes(arm)) throw Error("invalid_arm");
  const assert=(v,k)=>{if(!v)throw Error(k)};
  const originalLearningTools=managed.learningTools.bind(managed);
  managed.learningTools=(tools,stores)=>originalLearningTools(tools,stores).map(t=>arm==="default"&&t.type==="memory"?((({instructions,...rest})=>rest)(t)):t);
  const baseTools=managed.sessionTools.bind(managed);
  managed.sessionTools=async(...args)=>(await baseTools(...args)).map(t=>t.type==="mcp"&&t.server_label==="aicafe"?{...t,allowed_tools:allowedMcp()}:t);
  const actualCreate=managed.createSession.bind(managed);
  managed.createSession=async cfg=>{
    const mem=cfg.tools.find(t=>t.type==="memory"),mcp=cfg.tools.find(t=>t.type==="mcp"&&t.server_label==="aicafe");
    assert(mem&&Boolean(mem.instructions)===(arm==="custom"),"pre_create_arm_mismatch");
    assert(mcp&&Array.isArray(mcp.allowed_tools)&&[...peerNames].every(n=>!mcp.allowed_tools.includes(n))&&[...peerNames].every(n=>cfg.tools.some(t=>t.type==="function"&&t.name===n&&t.defer_loading)),"peer_transport_not_isolated");
    log("CREATE_CONFIG",{kind:cfg.metadata.kind,guidance:mem.instructions?"custom":"default",nativeToolSearch:cfg.tools.some(t=>t.type==="tool_search"),deferredPeers:2});
    const ss=await actualCreate(cfg),actual=ss.agent.tools.find(t=>t.type==="memory");
    assert(actual&&Boolean(actual.instructions)===(arm==="custom"),"provider_config_mismatch");
    return ss;
  };
}
