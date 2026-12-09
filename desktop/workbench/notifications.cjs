const workflowNotificationStatuses = new Set(['complete', 'needs_check', 'unavailable', 'round_limit', 'unresolved']);

class CompletionNotifications {
  constructor({store, busy, render, changed, attention, playSound}) {
    Object.assign(this, {store, busy, render, changed, attention, playSound});
  }
  refresh() {
    const count = this.store.state.chats.filter(chat =>
      chat.unread && !this.busy(chat.id) && !['queued', 'running'].includes(chat.workflow?.status)
    ).length;
    this.render(count);
    return count;
  }
  complete(chatId, {workflow = false, run, reply = false} = {}) {
    // Only the owner of the submitted task may announce completion.
    if (this.busy(chatId)) return false;
    const chat = this.store.get('chats', chatId);
    const flow = run || chat.workflow;
    if (workflow !== Boolean(flow) || (workflow && !workflowNotificationStatuses.has(flow.status))) return false;
    chat.unread = true;
    this.store.scheduleSave();
    this.changed();
    this.refresh();
    this.attention();
    if (reply && !workflow && this.store.state.settings?.replySound === true) this.playSound();
    return true;
  }
  read(chatId) {
    const chat=this.store.get('chats', chatId);
    if(chat.unread){
      chat.unread = false;
      this.store.save();
      this.changed();
    }
    this.refresh();
  }
}
module.exports = {CompletionNotifications};
