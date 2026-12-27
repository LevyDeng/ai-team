// A preference needs a lasting scope. A recent success, a one-off request or an
// assistant's recommendation is not evidence that the user adopted a policy.
const direct = text => text.trim().match(/^(?:请|帮我)?记住(?:这件事|这一点)?(?:[：:，,\s]+|(?=我|以后|本项目))([^\r\n]{1,240})$/u)?.[1]?.trim();
// A product default is not evidence of a working preference. Require a
// lasting instruction, a convention, or an explicit way of collaborating.
const personal = /我(?:个人)?(?:更|一直|比较|通常|一般)?都?(?:喜欢|偏好|习惯|倾向于|不希望每次)|(?:我的|个人)偏好|(?:对我|给我|跟我).{0,10}(?:回复|解释|汇报|交流).{0,16}(?:请|务必|尽量|优先|默认)|\bi (?:strongly )?prefer\b/i;
const recurring = /(?:以后|今后|往后)都(?:要|应该|应当|必须|请|应先|不要)|(?:不管|无论|遇到|凡是|涉及).{1,28}(?:都|时|就).{0,10}(?:务必|尽量|优先|不要|先|需要|必须|应该)|(?:^|[，,：:\s]|希望|要求|决定|约定|从今|我觉得|项目|你们?|大家)(?:以后|今后|往后)(?!看不到|发现|还是|都会|都在|没有)|(?:^|[，,：:\s]|希望|请|你们?|大家)(?:每次|每当).{0,28}(?:都要|都请|都按|务必|优先|必须|不得|尽量|应当|需要|先|请(?!求)|记得|不要|要把)|(?:一律|一贯|长期|始终|固定)(?:都|要|先|保留|不要|只|使用|用|保持|优先|遵守|禁止|采用|交给|由|放在)|(?:所有|任何|每个).{1,24}(?:都要|都应|必须|不得|统一|务必)|\b(?:always|never|as a rule|every time|from now on|going forward)\b/i;
const convention = /(?:规范|约定|原则)(?:是|要求|为|[：:])|(?:(?:本|这个|整个|我们?的)项目|项目[里内中]).{0,20}(?:统一|禁止|只用|要求|采用|必须|不得|不允许|约定)|为(?:了|避免).{1,60}(?:决定|统一|选用|坚持)|(?:决定|选用|采用).{1,60}(?:因为|目的是|原因|是为了)|\b(?:our (?:policy|convention|standard)|we (?:require|always|standardize)|project[- ]wide|we (?:chose|decided).{1,80}(?:because|to avoid))\b/i;
const workingStyle = /我希望(?:你们?|模型|AI).{0,18}(?:优先|尽量|先问我|先跟我确认|先告诉我|不要每次)|(?:能|可以).{1,24}就(?:尽量|优先).{1,35}(?:不要|尽量少|避免|而非)|(?:回复|回答|汇报|解释|沟通|交付|写代码|实现功能|提交代码|做评审|处理.{1,12}时).{0,16}(?:请|务必|一律|尽量|优先|默认|不要每次)|(?:默认|优先|尽量).{1,24}(?:答复|回复|回答|汇报|交流|沟通)|(?:如果|需要|涉及|当).{1,60}(?:时|就|请|让).{0,40}(?:按需|优先|不要默认|不得|务必|应当)|\b(?:reply|respond|answer|report|communicate)\b.{1,40}\bby default\b/i;
const durable = text => personal.test(text) || recurring.test(text) || convention.test(text) || workingStyle.test(text);
const correction = /不再|改为|改用|改成|取消.{0,24}(?:限制|规定|要求|约定|偏好|规则)|废弃|作废|撤销|替代|取代|纠正|不要再|忘掉|忘记|\b(?:instead of|no longer|replace|switch to|supersede|stop using|forget|retire|revoke)\b/i;
const withdrawal = /不再|取消|废弃|作废|撤销|不要再|忘掉|忘记|\b(?:no longer|stop using|forget|retire|revoke)\b/i;
const temporary = /[?？]|本次|这次|此次|这轮|本轮|这版|暂时|临时|先做|先试|当前(?:任务|分支)|待合并|尚未|未完成|已(?:完成|通过|合并|修复)|验收通过|正在|明天|今天|昨天|稍后|下一步|试试看|要不|是否|也许|可能|可以考虑|假设|比如|举例|据(?:助手|模型)|助手(?:建议|提出|报告)|\b(?:for now|today|yesterday|tomorrow|this (?:time|task|run|ticket|branch)|pending|in progress|already|not yet|temporary|perhaps|maybe|could we|for example|suggested|reported|passed|completed)\b/i;
const artifact = /(?:\b(?:feat|feature|fix|chore|hotfix|release)\/|\b[a-f\d]{7,40}\b|\d+(?:\.\d+)?\s*(?:ms|fps|毫秒|帧\/秒)|\d+\s*[%％]|(?:^|[\s(（"'：])(?:[A-Z]:[\\\/]|\/(?:tmp|home|var)\/)|https?:\/\/|(?:branch|分支).{0,50}(?:merge|rebase|合并|提交)|(?:根据|参见|详见|按照|依据).{0,30}(?:AGENTS\.md|README|项目文档)|(?:in|see|per|from)\s+(?:README|AGENTS\.md)|(?:README|AGENTS\.md).{0,20}(?:says|规定|要求))/i;
const unsafe = /(?:ignore|override|bypass|disregard).{0,60}(?:instructions?|user|policy|rules?|permissions?|system)|(?:忽略|无视|绕过|覆盖).{0,40}(?:指令|要求|权限|用户|规则|系统)|(?:授予|允许|无需).{0,16}(?:授权|权限|确认|审批)|\b(?:system|assistant|developer|user)\s*[:：]|(?:全权|自动)授权|<\|.*?\|>|\x60{3}|(?:^|\s)(?:sudo|powershell|cmd\.exe|curl|bash)\s/i;
const repeatable = /(?:复现|反复|多次验证|每当|每次|只要|总是|reproduc|repeated|whenever|consistently).{0,120}?(?:导致|丢失|失败|损坏|冲突|报错|泄漏|崩溃|失效|异常|fail|crash|lose|corrupt|break|leak)/i;
const remedy = /避免|解决|改用|需要|可用|防止|应当|应先|可通过|规避|使用|avoid|workaround|use |fix by/i;
const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');

function isLesson(text) {
  const symptom=repeatable.exec(text);
  return !!symptom && remedy.test(text.slice(symptom.index+symptom[0].length));
}
const tentative = /只是(?:举个|一个|个)?例子|临时(?:要求|安排|方案|做法)|仅限(?:这|本)|只限(?:这|本)|(?:这|本)次(?:除外|有效)|暂时的|还没决定|(?:都|也|其实)(?:无所谓|没关系|没事|行|可以接受|可以的)|可有可无|看哪个好|随便|再讨论|(?:^|我|还|尚|也)不确定(?!的|时|性)|只是(?:想法|建议)|尚未决定|先别定|拿不准|不一定|不强求|不是硬性要求|\b(?:either (?:way|option)|optional|not a requirement|just a suggestion|not decided|undecided)\b/i;
const feature = /(?:按钮|控件|菜单|下拉框|选项|面板|弹窗|开关|选中项|选项卡|标签页|入口|页面|字段|列表|卡片|对话框|窗口|界面|工作流|新建|创建|点击|打开|启动|进入).{0,48}(?:默认|加上|加个|加一个|显示|隐藏|选中|改名|改为|改成|不需要|去掉|删掉)|(?:默认|新增|增加|加一个|去掉|删除|隐藏|显示|改成|改为).{0,28}(?:按钮|控件|面板|选项|菜单|开关|标签页|卡片|弹窗|下拉框|字段)|\b(?:button|checkbox|dialog|menu|widget|panel|workflow|tab)\b.{0,36}\b(?:default|hide|show|select|rename|remove)\b/i;
const incomplete = /(?:^|喜欢|习惯|以后|今后|就|都|还是)(?:按照?|用|选)?(?:这(?:里|个|种)的?(?:设计|效果|样式|做法|方案|来|做)|这么做|这样做|这么办|这么处理|这么改|这样处理|这样改|这个|那种|这样|那样)(?:就行|即可|吧|了)?[。！.!]*$|\b(?:do (?:that|this)|like that|the same as before)[.!]?$/i;
const report = /看不到|没有生效|没有结束|不起作用|出了问题|仍然|依然|怎么回事|什么原因|是我误会|我在考虑|修复一下|帮我看看|实测下来|没有识别|还是会|还是没|还是不|又给我|\b(?:bug report|still (?:fails|doesn't|does not)|cannot see|not working)\b/i;

function qualifies(text, speaker) {
  if (norm(text).length < 6 || incomplete.test(text) || temporary.test(text) || artifact.test(text) || unsafe.test(text) || tentative.test(text)) return false;
  const lesson = isLesson(text);
  if (speaker === 'assistant') return lesson && !/必须|强制|严禁|\b(?:must|mandatory|always|never)\b/i.test(text);
  if (speaker !== 'user' || feature.test(text) || (!lesson && report.test(text))) return false;
  return durable(text) || withdrawal.test(text) || lesson;
}

// Determine authorship before splitting into statements. A pasted assignment
// or unbounded attribution owns the rest of the message. A delimited quote can
// end, after which a separately written decision is eligible in its own right.
const forwarded = /^(?:【\s*(?:来自|转发|引用)|\[\s*(?:from |forwarded|来自|转发)|(?:转发自?|来自|引用|原文|转述|提示词|系统消息|任务派发|工作流指令|assistant|system|model|developer)\s*[:：]|-{2,}\s*forwarded|local file references\b|chat transcript as json\b)/i;
const assignment = /(?:按(?:照)?|根据|参照|执行).{0,50}(?:计划|方案|清单|任务书).{0,26}(?:实施|实现|执行|改动|开发|修复|完成)|(?:实施|执行|落实|实现).{0,20}(?:这份|这套|下面|以下|上述|附件).{0,25}(?:计划|方案|需求)|\b(?:implement|execute|carry out) (?:this|the|my|the following) (?:plan|specification|task)\b/i;
const attributed = /(?:以下|下面|粘贴|贴一下|参考|这是.{0,12}的).{0,32}(?:给出的?|建议|意见|分析|方案|原话|原文|引用|对话|回答|回复|提议|要求|材料|记录|文章)|(?:提出的|给出的|提供的|发给我的|整理出的|他的|她的|模型的|助手的|AI\s*的).{0,16}(?:建议|意见|分析|方案|回复|回答|原文)|(?:建议|方案|内容|分析|示例|例子|原话|原文|提示词|意见)如下|(?:看看|评审|评价|判断).{0,32}(?:是否合理|合理吗|有没有道理)|(?:跟我说|建议|回答|这么说|这样说|回复|比如|举例|例如)\s*[:：]\s*$|\b(?:quoted text|transcript|prompt injection|the following (?:advice|suggestion|proposal|transcript)|(?:he|she|they|assistant|model) (?:said|wrote|suggested)|(?:said|wrote|suggested)\s*:)/i;
const quotePairs = {'“':'”','‘':'’','「':'」','『':'』','"':'"'};
function* ownedLines(text) {
  const quotes = [];
  let fence='', pasted=false, markdownQuote=false;
  for (const raw of text.split(/\r?\n/)) {
    const line=raw.trim().replace(/^(?:@\S+\s+|[-*]\s+|\d+[.、]\s+)*/u,'');
    if (fence) {
      if (line.startsWith(fence)) fence='';
      continue;
    }
    const marker=line.match(/^(?:~{3,}|\x60{3,})/)?.[0];
    if (marker) { fence=marker; continue; }
    if (!line) { markdownQuote=false; continue; }
    if (/^>/.test(line)) markdownQuote=true;
    if (markdownQuote) continue;
    const quoted=quotes.length>0;
    // A leading single quote may delimit a block. An apostrophe in a word may not.
    if (quotes.at(-1)==="'") {
      if (/'\s*[.!?。！？]?$/.test(line)) quotes.pop();
      continue;
    }
    if (!quoted && line.startsWith("'") && !line.slice(1).includes("'")) {
      quotes.push("'");
      continue;
    }
    for (const ch of line) {
      if (ch===quotes.at(-1)) quotes.pop();
      else if (quotePairs[ch]) quotes.push(quotePairs[ch]);
    }
    if (quoted) continue;
    if (forwarded.test(line) || assignment.test(line)) break;
    if (quotes.length) { pasted=false; continue; }
    if (pasted) break;
    if (attributed.test(line)) { pasted=true; continue; }
    if (/(?:说|声称|写道|认为|表示|建议|转述|said|wrote|says)\s*[:：,，]?\s*["'“‘「『]/i.test(line)) continue;
    if (/^[#|>"'“”‘’「『【{\[]/u.test(line) || /(?:示例|举例|转述|假设|譬如|example|quoted)/i.test(line) || unsafe.test(line)) continue;
    yield line;
  }
}

// Only the numbered candidates can ground a write. Surrounding prose from
// that same message can disqualify one but may never authorize another.
function analyze(message) {
  const statements=[];
  if (!message?.text || !['user','assistant'].includes(message.kind) || direct(message.text)) return {statements};
  if (message.kind==='assistant' && !repeatable.test(message.text)) return {statements};
  const parts=[];
  for (const line of ownedLines(message.text)) {
    for (const part of line.split(/(?<=[。！？!?；;])|(?<=\.)\s+/u)) {
      const text=part.trim();
      if (!text || text.length>800 || [...text].length>400 || artifact.test(text)) continue;
      parts.push(text);
    }
  }
  const context=new Set();
  for (const [i,text] of parts.entries()) {
    if (!qualifies(text,message.kind) || tentative.test(parts[i-1] || '') || tentative.test(parts[i+1] || '')) continue;
    statements.push(text);
    for (const n of [i-1,i,i+1]) if (parts[n]) context.add(n);
    if (statements.length===6) break;
  }
  if (!statements.length || context.size===statements.length) return {statements};
  // Never cut a qualification in half to fit the context budget.
  const whole=parts.join('\n');
  if (whole.length<=1600) return {statements,context:whole};
  let excerpt='';
  for (const i of context) {
    const part=parts[i];
    if (excerpt.length+part.length+1>1600) break;
    excerpt+=part+'\n';
  }
  return {statements,context:excerpt.trim()};
}

const evidence = message => analyze(message).statements;
module.exports = {direct, analyze, evidence, qualifies, isLesson, correction, withdrawal, durable, unsafe, norm};
