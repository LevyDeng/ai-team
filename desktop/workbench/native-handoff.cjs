const {historyFor}=require('./conversations.cjs');
const moderator=require('./moderator.cjs');
const {effectiveRole,canSummarizeContext,supportsContextRollover,validContextRollover}=require('./chat-settings.js');
const retryMs=15*60*1000;
const own=(map,key)=>map&&Object.hasOwn(map,key)?map[key]:undefined;
const scope=(chat,role)=>({moderatorRoleId:role.id,moderatorMemory:own(chat.nativeHandoffs,role.id)});
function bestMemory(chat,role,messages){
  const candidate=scope(chat,role);
  const ownMemory=moderator.memory(candidate,messages);
  const groupMemory=moderator.memory(chat,messages);
  return ownMemory && (!groupMemory || ownMemory.index>groupMemory.index) ? candidate : chat;
}
function apply(chat,role,messages){
  return moderator.applyMemory(bestMemory(chat,role,messages),messages);
}
function due(chat,role,now=Date.now()){
  const threshold=role.contextRolloverTokens,record=own(chat.nativeSessions,role.id);
  if(!supportsContextRollover(role)||!validContextRollover(threshold)||!threshold||
    !record||!require('./native-sessions.cjs').validId(record.id)||record.confirmed!==true||record.restorable===false||record.status!=='ready'||
    !Number.isSafeInteger(record.lastContextTokens)||record.lastContextTokens<threshold||!record.contextUpdatedAt||record.contextUpdatedAt<(record.lastSubmittedAt||0)||
    record.rolloverAttemptedAt===record.contextUpdatedAt||record.rolloverRetryAfter>now||
    (own(chat.nativeHandoffs,role.id)?.at||0)+retryMs>now)return;
  return record;
}
function sharedModerator(chat,project,store){
  if(chat.relayReplies===false||chat.moderatorCompression===false||
    !chat.moderatorRoleId||!chat.roleIds.includes(chat.moderatorRoleId))return;
  const host=store.get('roles',chat.moderatorRoleId);
  if(host.enabled===false||!canSummarizeContext(host)||!project.directories.some(dir=>dir.locationId===host.locationId))return;
  return effectiveRole(chat,host);
}
function summarizer(chat,role,project,store){
  // Share one summary in relay-enabled groups. Never send independent
  // history to another role or launch a vendor without isolated tools.
  return sharedModerator(chat,project,store) ?? (canSummarizeContext(role)?role:undefined);
}
async function rotate({chat,role,project,agents,store,signal,taskId,onPhase}){
  const binding=due(chat,role);
  if(!binding||signal.aborted)return false;
  const raw=()=>historyFor({...chat,ignoreModeratorMemory:true},role);
  const source=raw();
  // Short visible chats can still sit on very large native tool traces. Retain
  // the newest messages verbatim and compact at least two older ones.
  if(source.length<3)return false;
  const originalId=binding.id,relay=chat.relayReplies;
  const check=()=>{
    if(signal.aborted||store.get('chats',chat.id)!==chat||chat.disbandedAt||
      chat.relayReplies!==relay||!chat.roleIds.includes(role.id)||own(chat.nativeSessions,role.id)!==binding||binding.id!==originalId)return false;
    const current=effectiveRole(chat,store.get('roles',role.id));
    return current.enabled!==false&&current.contextRolloverTokens===role.contextRolloverTokens&&current.engine===role.engine;
  };
  const retain=Math.min(8,source.length-2);
  const best=bestMemory(chat,role,source);
  const prior=moderator.memory(best,source);
  const planScope={...scope(chat,role),moderatorMemory:prior&&{...prior,roleId:role.id}};
  let replacement=planScope.moderatorMemory;
  // Reuse short tails verbatim instead of paying for another minor refresh.
  const task=(!prior||source.length-retain-prior.index-1>=4)
    ? moderator.plan('compact',role,planScope,{force:true,retain,sourceMessages:source}) : null;
  if(!task&&!prior)return false;
  const author=task?summarizer(chat,role,project,store):null;
  if(task&&!author)return false;
  binding.rolloverAttemptedAt=binding.contextUpdatedAt;
  binding.rolloverRetryAfter=Date.now()+retryMs;
  store.save();
  if(task&&author){
    try{
      const result=await moderator.coordinator({agents,store,chat,role:{...author,codexDesktopTools:false,workflowRouting:true},project,signal,taskId,onPhase,manualRefresh:true,
        commitSummary(task,result){
          if(!check()||summarizer(chat,role,project,store)?.id!==author.id)
            throw new Error('会话或设置已变更，保留原生会话。');
          moderator.commit(planScope,task,result,role.id,raw());
          replacement=planScope.moderatorMemory;
        }}).refreshSummary(task);
      if(result.status!=='complete')return false;
    }catch{ return false; }
  }
  if(!check()||!moderator.memory({...planScope,moderatorMemory:replacement},raw()))return false;
  const previous=chat.nativeHandoffs,previousGroup=chat.moderatorMemory;
  const {index,...saved}=replacement;
  chat.nativeHandoffs={...previous,[role.id]:{...saved,at:Date.now()}};
  if(task&&sharedModerator(chat,project,store)?.id===author.id){
    // The designated moderator summarized shared history: let the next role
    // reuse it instead of paying for the same prefix again.
    chat.moderatorMemory={...saved,roleId:author.id};
  }
  delete chat.nativeSessions[role.id];
  try{store.save();}catch(error){chat.nativeSessions[role.id]=binding;chat.nativeHandoffs=previous;chat.moderatorMemory=previousGroup;throw error;}
  return true;
}
module.exports={apply,due,rotate};
