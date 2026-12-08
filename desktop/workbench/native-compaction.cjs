const {nativeCompactionTokens}=require('./chat-settings.js');

function openCodeConfig(previous, tokens, mcp){
  let config={};
  if(previous){
    try{config=JSON.parse(previous);}
    catch{throw new Error('OpenCode 的启动配置不是有效 JSON，无法在不覆盖原设置的情况下应用压缩预留。');}
    if(!config||Array.isArray(config)||typeof config!=='object')
      throw new Error('OpenCode 的启动配置必须是 JSON 对象。');
  }
  if(mcp)config={...config,mcp:{...config.mcp,...mcp}};
  if(tokens){
    // OpenCode 1 uses reserved; OpenCode 2 accepts it as a legacy alias for buffer.
    const {buffer,...compaction}=config.compaction||{};
    config.compaction={...compaction,reserved:tokens};
  }
  return JSON.stringify(config);
}
function environment(role,env,mcp){
  const tokens=role.moderatorTask?0:nativeCompactionTokens(role);
  if(role.engine==='claude'&&tokens)env.CLAUDE_CODE_AUTO_COMPACT_WINDOW=String(tokens);
  if(role.engine==='antigravity'&&tokens)env.AGY_CLI_AUTO_COMPACT_OVERRIDE=String(tokens);
  if(role.engine==='opencode'&&(tokens||mcp)){
    env.OPENCODE_CONFIG_CONTENT=openCodeConfig(tokens?env.OPENCODE_CONFIG_CONTENT:undefined,tokens,mcp);
  }
}
module.exports={environment,openCodeConfig};
