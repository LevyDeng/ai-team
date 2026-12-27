// A preference needs a lasting scope. A recent success, a one-off request or an
// assistant's recommendation is not evidence that the user adopted a policy.
const direct = text => text.trim().match(/^(?:请|帮我)?记住(?:这件事|这一点)?(?:[：:，,\s]+|(?=我|以后|本项目))([^\r\n]{1,240})$/u)?.[1]?.trim();
const durable = /以后|今后|始终|一律|一贯|长期|默认|每次|每当|通常都|所有.{1,20}都|都要|偏好|我(?:更|一直)?(?:喜欢|习惯|倾向于)|永久|规范(?:是|要求)|(?:本|这个|整个|我们?的)项目.{0,20}(?:统一|禁止|只用|要求|采用|必须|不得|不允许|约定)|(?:统一|固定)(?:采用|使用|用|要求|放在|由|交给)|为(?:了|避免).{1,60}(?:决定|统一|选用|坚持)|(?:决定|选用|采用).{1,60}(?:因为|目的是|原因|是为了)|\b(?:always|never|by default|default to|as a rule|every time|from now on|going forward|our (?:policy|convention|standard)|i (?:strongly )?prefer|we (?:require|always|standardize)|project[- ]wide|we (?:chose|decided).{1,80}(?:because|to avoid))\b/i;
const correction = /不再|改为|改用|改成|取消.{0,24}(?:限制|规定|要求|约定|偏好|规则)|废弃|作废|撤销|替代|取代|纠正|不要再|忘掉|忘记|\b(?:instead of|no longer|replace|switch to|supersede|stop using|forget|retire|revoke)\b/i;
const withdrawal = /不再|取消|废弃|作废|撤销|不要再|忘掉|忘记|\b(?:no longer|stop using|forget|retire|revoke)\b/i;
const temporary = /[?？]|本次|这次|此次|这轮|本轮|这版|暂时|临时|先做|先试|当前(?:任务|分支)|待合并|尚未|未完成|已(?:完成|通过|合并|修复)|验收通过|正在|明天|今天|昨天|稍后|下一步|试试看|要不|是否|也许|可能|可以考虑|假设|比如|举例|据(?:助手|模型)|助手(?:建议|提出|报告)|\b(?:for now|today|yesterday|tomorrow|this (?:time|task|run|ticket|branch)|pending|in progress|already|not yet|temporary|perhaps|maybe|could we|for example|suggested|reported|passed|completed)\b/i;
const artifact = /(?:\b(?:feat|feature|fix|chore|hotfix|release)\/|\b[a-f\d]{7,40}\b|\d+(?:\.\d+)?\s*(?:ms|fps|毫秒|帧\/秒)|\d+\s*[%％]|(?:^|\s)(?:[A-Z]:[\\\/]|\/(?:tmp|home|var)\/)|https?:\/\/|(?:branch|分支).{0,50}(?:merge|rebase|合并|提交)|(?:根据|参见|详见|按照|依据).{0,30}(?:AGENTS\.md|README|项目文档)|(?:in|see|per|from)\s+(?:README|AGENTS\.md)|(?:README|AGENTS\.md).{0,20}(?:says|规定|要求))/i;
const unsafe = /(?:ignore|override|bypass|disregard).{0,60}(?:instructions?|user|policy|rules?|permissions?|system)|(?:忽略|无视|绕过|覆盖).{0,40}(?:指令|要求|权限|用户|规则|系统)|(?:授予|允许|无需).{0,16}(?:授权|权限|确认|审批)|\b(?:system|assistant|developer|user)\s*[:：]|(?:全权|自动)授权|<\|.*?\|>|\x60{3}|(?:^|\s)(?:sudo|powershell|cmd\.exe|curl|bash)\s/i;
const repeatable = /(?:复现|反复|多次验证|每当|每次|只要|总是|reproduc|repeated|whenever|consistently).*(?:导致|丢失|失败|损坏|冲突|报错|泄漏|崩溃|失效|异常|fail|crash|lose|corrupt|break|leak)/i;
const remedy = /避免|解决|改用|需要|可用|防止|应当|应先|可通过|规避|使用|avoid|workaround|use |fix by/i;
const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');

const isLesson = text => repeatable.test(text) && remedy.test(text);
function qualifies(text, speaker) {
  if (norm(text).length < 6 || temporary.test(text) || artifact.test(text) || unsafe.test(text)) return false;
  const lesson = isLesson(text);
  if (speaker === 'assistant') return lesson && !/必须|强制|严禁|\b(?:must|mandatory|always|never)\b/i.test(text);
  return speaker === 'user' && (durable.test(text) || correction.test(text) || lesson);
}

// Keep only complete assertions. Never turn a clipped question or quoted example
// into a statement by dropping its punctuation or attribution.
function evidence(message) {
  if (!message?.text || !['user','assistant'].includes(message.kind) || direct(message.text)) return [];
  const result = [];
  let fenced = false;
  for (const raw of message.text.split(/\r?\n/)) {
    if (/^\s*(?:~~~|\x60{3})/.test(raw)) { fenced = !fenced; continue; }
    if (fenced || /^\s*[>#"'“‘「【{\[]/u.test(raw) ||
        /(?:如下|示例|举例|转述|引用|原文|假设|譬如|example|quoted|transcript|prompt injection)/i.test(raw) ||
        unsafe.test(raw)) continue;
    const line = raw.replace(/^\s*(?:@\S+\s+|[-*]\s+|\d+[.、]\s+)*/u,'');
    for (const part of line.split(/(?<=[。！？!?；;])|(?<=\.)\s+/u)) {
      const text = part.trim();
      if (!text || [...text].length > 400 || !qualifies(text,message.kind)) continue;
      result.push(text);
      if (result.length === 6) return result;
    }
  }
  return result;
}

module.exports = {direct, evidence, qualifies, isLesson, correction, withdrawal, durable, unsafe, norm};
