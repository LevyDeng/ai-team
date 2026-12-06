function pauseAfterNode(flow) {
  if (!flow.stopAfterNode || flow.pending || flow.stopUnconfirmed ||
      !['running', 'queued'].includes(flow.status)) return false;
  flow.status = 'paused';
  flow.reason = '已按请求暂停，继续后将从保存的进度接着运行。';
  return true;
}

function allowBackup(flow, receipt) {
  return !flow.stopAfterNode || (receipt?.stopConfirmed !== false &&
    !['REMOTE_STOP_UNCONFIRMED', 'CLI_SHUTDOWN_STALLED'].includes(receipt?.errorCode));
}

module.exports = { pauseAfterNode, allowBackup };
