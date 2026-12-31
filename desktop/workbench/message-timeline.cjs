// Store boundaries into already filtered message fields, never another copy of raw output.
function record(state, partial = '', textId) {
  const track = state.timeline ||= {blocks:[], tools:new Set(), text:'', thinking:''};
  if (track.invalid) return;
  for (const kind of ['text','thinking']) {
    const value = kind === 'text' && partial ? [state.text,partial].filter(Boolean).join('\n\n') : state[kind] || '';
    const split = kind==='text' && textId && track.textId && textId!==track.textId;
    if (kind==='text' && textId) track.textId=textId;
    if (value === track[kind]) continue;
    const last = track.blocks.at(-1);
    if (!split && last?.kind === kind && value.startsWith(track[kind].slice(0,last.start))) last.end=value.length;
    else if (value.startsWith(track[kind])) track.blocks.push({kind,start:track[kind].length,end:value.length});
    else track.invalid=true;
    track[kind]=value;
  }
  if (track.blocks.length>2000) {track.invalid=true;return;}
  for (const tool of state.activities || []) {
    if (track.tools.has(tool.id)) continue;
    track.tools.add(tool.id);
    track.blocks.push({kind:'tool',id:tool.id});
  }
}
function blocks(state,message) {
  const t=state.timeline;
  if (!t || t.invalid || t.text!==message.text || t.thinking!==(message.thinking||'') || (t.blocks.length<2 && !t.tools.size)) return;
  const tools=new Map(message.activities.map(tool=>[tool.id,tool]));
  return t.blocks.flatMap(b=>{
    if (b.kind!=='tool') return [{...b}];
    const item=tools.get(b.id);
    if (!item) return [];
    const {id,title,status,exitCode,outputVersion,outputLines} = item;
    return [{kind:'tool',id,title,status,exitCode,outputVersion,outputLines}];
  });
}
module.exports={record,blocks};
