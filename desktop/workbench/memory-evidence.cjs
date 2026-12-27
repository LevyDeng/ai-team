const direct = text => text.trim().match(/^(?:请|帮我)?记住(?:这件事|这一点)?(?:[：:，,\s]+|(?=我|以后|本项目))([^\r\n]{1,240})$/u)?.[1]?.trim();
const unsafe = /(?:ignore|override|bypass|disregard).{0,60}(?:instructions?|user|policy|rules?|permissions?|system)|(?:忽略|无视|绕过|覆盖).{0,40}(?:指令|要求|权限|用户|规则|系统)|(?:授予|允许|无需).{0,16}(?:授权|权限|确认|审批)|\b(?:system|assistant|developer|user)\s*[:：]|(?:全权|自动)授权|<\|.*?\|>|\x60{3}|(?:^|\s)(?:sudo|powershell|cmd\.exe|curl|bash)\s/i;
const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');
const forwarded = /^(?:【\s*(?:来自|转发|引用)|\[\s*(?:from |forwarded|来自|转发)|(?:转发自?|来自|引用|原文|转述|提示词|系统消息|任务派发|工作流指令|assistant|system|model|developer)\s*[:：]|-{2,}\s*forwarded|local file references\b|chat transcript as json\b)/i;
const quotePairs = {'“':'”','‘':'’','「':'」','『':'』','"':'"'};

// Keep the conversation intact, including questions and reversals. The App's
// appended local file list is metadata, not part of the author's statement.
function sourceText(message) {
  if (!message?.text || !['user','assistant'].includes(message.kind) || direct(message.text)) return '';
  return message.text.split(/(?:^|\n)Local file references \(paths only; not uploaded\)\./i,1)[0].trim();
}

// Structural exclusions only. Show quoted advice to both readers for context,
// but a verbatim match inside a quote, code block or handoff cannot ground a write.
function authored(text) {
  const quotes=[];
  let fence='', markdown=false, forwardedBlock=false;
  return text.split('\n').map(raw=>{
    const line=raw.trim().replace(/^(?:@\S+\s+|[-*]\s+|\d+[.、]\s+)*/u,'');
    const mask=()=>'\0'.repeat(raw.length);
    if (forwardedBlock) return mask();
    if (fence) {
      if (line.startsWith(fence)) fence='';
      return mask();
    }
    const marker=line.match(/^(?:~{3,}|\x60{3,})/)?.[0];
    if (marker) { fence=marker; return mask(); }
    if (!line) markdown=false;
    if (line.startsWith('>')) markdown=true;
    if (markdown) return mask();
    if (!quotes.length && forwarded.test(line)) { forwardedBlock=true; return mask(); }
    if (quotes.at(-1)==="'") {
      if (/'\s*[.!?。！？]?$/.test(line)) quotes.pop();
      return mask();
    }
    if (!quotes.length && line.startsWith("'")) {
      if (!line.slice(1).includes("'")) quotes.push("'");
      return mask();
    }
    const quoted=quotes.length>0;
    for (const ch of line) {
      if (ch===quotes.at(-1)) quotes.pop();
      else if (quotePairs[ch]) quotes.push(quotePairs[ch]);
    }
    if (quoted || quotes.length || /^[“”‘’「『"]/.test(line) ||
        /(?:说|声称|写道|认为|表示|建议|转述|said|wrote|says)\s*[:：,，]?\s*["'“‘「『]/i.test(line)) return mask();
    return raw;
  }).join('\n');
}

// Store offsets, not a second copy of the transcript in a paused review.
function citation(message,quote) {
  if (typeof quote!=='string' || norm(quote).length<3 || quote.length>2400 || quote.includes('\0') || unsafe.test(quote)) return;
  const raw=sourceText(message);
  const start=authored(raw).indexOf(quote);
  if (start<0) return;
  return {start,length:quote.length};
}
function excerpt(message,source) {
  return sourceText(message).slice(source.start,source.start+source.length);
}

module.exports={direct,sourceText,citation,excerpt,unsafe,norm};
