const { gitRunner } = require('./git-runner.cjs');
const git = require('./git-repository.cjs');
const origins = require('./git-origins.cjs');
const visits = require('./git-worktree-history.cjs');
const { bindingFor, projectForChat } = require('./project-directories.cjs');

const readOnly = new Set(['status','refs','log','stashes','diff','trees','task','removal-info']);
const switching = new Set(['worktree-add','bind']);
// Parent merges check both endpoints separately, which may not include the active chat's tree.
const safeDuringTask = new Set(['fetch','worktree-lock','worktree-unlock','worktree-remove','worktree-add','bind','integrate-parent']);

function treeByRoot(repo, trees, root) {
  const tree = typeof root === 'string' && trees.find(item => repo.key(item.root) === repo.key(root));
  if (!tree || tree.bare || tree.prunable) throw new Error('工作树不存在或已失效，请刷新列表后重新绑定。');
  return tree;
}

async function verifyCheckout(repo, root, common) {
  const checkout = await git.checkout(repo);
  if (repo.key(checkout.root) !== repo.key(root) || repo.key(checkout.common) !== repo.key(common)) {
    throw new Error('工作树已不属于当前仓库，请检查目录或解除绑定。');
  }
}

function folderName(name, supplied) {
  const folder = supplied || name.replaceAll('/', '-');
  if (typeof folder !== 'string' || !folder || folder.length > 150 || /[\\/:*?"<>|\x00-\x1f]/.test(folder) ||
      /^[. ]|[. ]$/.test(folder) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(folder)) {
    throw new Error('工作树目录名无效，请使用不含路径分隔符的普通文件夹名称。');
  }
  return folder;
}

async function mapLimited(items, count, fn) {
  const result = [];
  let index = 0;
  await Promise.all(Array.from({length:Math.min(count, items.length)}, async () => {
    while (index < items.length) {
      const i = index++;
      result[i] = await fn(items[i],i);
    }
  }));
  return result;
}

class GitService {
  constructor({store, locations, busy = () => false, terminals = () => [], emit = () => {}, onIdle = () => {}}) {
    Object.assign(this, {store,locations,busy,terminals,emit,onIdle});
    this.writers = new Set();
  }

  scope({projectId, chatId, directory = 0}) {
    const project = this.store.get('projects', projectId);
    const chat = chatId ? this.store.get('chats',chatId) : undefined;
    if (chat && chat.projectId !== project.id) throw new Error('对话不属于此项目。');
    const config = Number.isInteger(directory) && project.directories[directory];
    if (!config) throw new Error('请选择有效的项目目录。');
    const location = this.store.get('locations',config.locationId);
    return {project, chat, config, location, directory, binding:bindingFor(chat, config)};
  }

  assertIdle(projectId) {
    if (this.writers.has(projectId)) throw new Error('项目正在执行 Git 操作，请稍后重试。');
  }

  async exclusive(projectId, fn) {
    this.assertIdle(projectId);
    this.writers.add(projectId);
    try { return await fn(); }
    finally { this.writers.delete(projectId); this.onIdle(); }
  }

  async context(scope, { configured = false, treeRoot } = {}) {
    const {config, location, binding} = scope;
    const at = await gitRunner(location, this.locations);
    const source = at(config.path);
    const {root:configuredRoot,common,relative} = await git.checkout(source);
    const configuredRepo = at(configuredRoot);
    let repo = configuredRepo, folder = config.path, trees;
    if (treeRoot || (binding && !configured)) {
      trees = await git.worktrees(configuredRepo);
      const tree = treeByRoot(source, trees, treeRoot || binding.root);
      repo = at(tree.root);
      folder = source.paths.join(tree.root,relative);
      await verifyCheckout(at(folder),tree.root,common);
      if (!treeRoot && (repo.key(binding.configuredRoot) !== repo.key(configuredRoot) || repo.key(folder) !== repo.key(binding.path))) {
        throw new Error('绑定的工作树与项目目录不匹配，请解除绑定后重新选择。');
      }
      if (!treeRoot && binding.treeId) {
        const ids = await repo.worktreeIds([tree.root]).catch(() => new Map());
        if (binding.treeId !== visits.identity(ids,repo,tree.root) || binding.repository !== origins.repositoryKey({repo,location,common})) {
          throw new Error('无法核实绑定工作树的身份，目录可能已被替换，请解除绑定后重新选择。');
        }
      }
    }
    return {...scope, configuredRoot, common, repo, relative, folder, trees};
  }

  async validate(chat,activeLocations) {
    const project = this.store.get('projects',chat.projectId);
    projectForChat(project,chat);
    const active = new Map();
    await mapLimited(project.directories,3,async (dir,directory) => {
      const bound = bindingFor(chat,dir);
      if (!bound && (activeLocations && !activeLocations.has(dir.locationId) ||
          !project.directories.some(other => other !== dir && other.locationId === dir.locationId))) return;
      const scope = this.scope({projectId:project.id,chatId:chat.id,directory});
      const ctx = await this.context(scope).catch(error => {
        if (bound) throw error;
        // Ordinary project directories do not require Git.
      });
      if (!ctx) return;
      const key = origins.repositoryKey(ctx), root = ctx.repo.key(ctx.repo.folder);
      if (active.has(key) && active.get(key) !== root) {
        throw new Error('同一仓库的项目目录指向不同工作树，请在 Git 面板中为本对话统一选择一个工作树。');
      }
      active.set(key,root);
    });
  }

  async directory(projectId, directory, chatId, treeRoot) {
    const scope = this.scope({projectId,chatId,directory});
    if (!scope.binding && !treeRoot) return scope.config;
    const {folder} = await this.context(scope, {treeRoot});
    return {...scope.config, path:folder, existing:true};
  }

  occupancy(ctx, root) {
    const {location,repo,config,configuredRoot} = ctx;
    const chats = [], projects = [];
    const matches = folder => {
      if (!folder) return false;
      if (folder === config.path) return repo.key(root) === repo.key(configuredRoot);
      return repo.paths.isAbsolute(folder) && repo.inside(root,folder);
    };
    for (const project of this.store.state.projects) {
      const dirs = project.directories.filter(dir => dir.locationId === location.id);
      if (!dirs.length) continue;
      if (dirs.some(dir => matches(dir.path))) projects.push(project.name);
      for (const chat of this.store.state.chats) {
        if (chat.projectId !== project.id || chat.disbandedAt) continue;
        if (!dirs.some(dir => {
          const entry = bindingFor(chat,dir);
          return entry ? repo.key(entry.root) === repo.key(root) : matches(dir.path);
        })) continue;
        const busy = this.busy(chat.id);
        chats.push({ id:chat.id, name:chat.name, projectId:project.id, running:Boolean(busy),
          role:typeof busy === 'string' ? busy : undefined });
      }
    }
    const terminals = this.terminals(location.id).filter(item => item.state !== 'ended' && matches(item.cwd)).length;
    return {chats, projects, terminals};
  }

  async treeList(ctx) {
    const {repo,configuredRoot,config} = ctx;
    const trees = ctx.trees || await git.worktrees(repo);
    const parent = await repo.absolute(config.worktreeRoot || configuredRoot + '-worktrees');
    const entries = await mapLimited(trees, 3, async tree => {
      const item = {...tree, path:repo.paths.join(tree.root,ctx.relative), ...this.occupancy(ctx,tree.root), current:repo.key(tree.root) === repo.key(repo.folder),
        configured:repo.key(tree.root) === repo.key(configuredRoot)};
      if (!tree.prunable && !tree.bare) {
        try {
          const state = await git.status(repo.at(tree.root));
          Object.assign(item, { dirty:state.files.length, branch:state.branch, head:state.head, token:state.token });
        } catch { item.unavailable = true; }
      }
      return item;
    });
    const index = await visits.catalog(ctx,entries);
    await origins.annotate(this.store,ctx,entries,index.ids);
    const history = visits.annotate(this.store,ctx,index,entries);
    const group = await this.repositoryDirectories(ctx);
    const mixed = group.some(item => repo.key(item.binding?.root || item.configuredRoot) !== repo.key(repo.folder));
    return {entries,parent,current:repo.folder,configuredRoot,history,mixed,groupSize:group.length,
      switchBlocked:ctx.chat && this.bindingIssue(ctx.chat)};
  }

  async repositoryDirectories(ctx) {
    const {repo,project,location} = ctx;
    const dirs = project.directories.filter(dir => dir.locationId === location.id);
    const group = await mapLimited(dirs,3,async config => {
      const binding = bindingFor(ctx.chat,config);
      if (config === ctx.config) return ctx;
      const checkout = await git.checkout(repo.at(config.path)).catch(() => undefined);
      if (!checkout || repo.key(checkout.common) !== repo.key(ctx.common)) {
        if (binding?.repository === origins.repositoryKey(ctx)) return {...ctx,config,binding,missing:true};
        return;
      }
      return {...ctx,config,binding,configuredRoot:checkout.root,relative:checkout.relative};
    });
    return group.filter(Boolean);
  }

  async makeBinding(ctx, root, base = {}, index) {
    const {repo,config,configuredRoot,relative} = ctx;
    index ||= await visits.catalog(ctx);
    const tree = typeof root === 'string' && index.find(root);
    if (!tree || tree.bare || tree.prunable) throw new Error('工作树不存在或已失效，请刷新列表后重新绑定。');
    if (repo.key(tree.root) === repo.key(configuredRoot)) return;
    const path = repo.paths.join(tree.root,relative);
    await verifyCheckout(repo.at(path),tree.root,ctx.common);
    return {...index.snapshot(tree),projectPath:config.path,configuredRoot,path,...base};
  }

  async bindingsFor(group,previous,root,index,created) {
    const next = previous.filter(entry => !group.some(({config}) =>
      entry.locationId === config.locationId && entry.projectPath === config.path));
    const base = created ? {baseHead:created.baseHead,baseBranch:created.baseBranch} : {};
    for (const item of group) {
      if (item.missing) throw new Error('同仓库的其他项目目录已失效，请先解除绑定或检查目录设置。\n' + item.config.path);
      const binding = await this.makeBinding(item,root,base,index).catch(error => {
        if (group.length === 1) throw error;
        throw new Error('无法同步切换此仓库的所有项目目录，请确认目标工作树中包含对应子目录。\n' + item.config.path + '\n' + error.message);
      });
      if (!binding || bindingFor({gitWorktrees:next},item.config)) continue;
      const old = item.binding;
      next.push(old?.treeId && old.treeId === binding.treeId ? {...old,...binding} : binding);
    }
    return next;
  }

  async createTree(ctx, input) {
    const {config,repo,configuredRoot} = ctx;
    if (input.sourceRoot !== undefined && (input.ref || input.existing)) throw new Error('请只选择一个工作树或起始分支。');
    const ref = input.ref && await git.branchRef(repo,input.ref,input.refHead,Boolean(input.existing));
    if (input.existing && !ref) throw new Error('请选择要检出的已有本地分支。');
    const name = input.existing ? ref.name : await git.newBranch(repo,input.name);
    const parent = await repo.absolute(config.worktreeRoot || configuredRoot + '-worktrees');
    const folder = repo.paths.join(parent,folderName(name,input.folder));
    if (!repo.inside(parent,folder) || repo.inside(ctx.common,folder) || repo.inside(repo.paths.join(configuredRoot,'.git'),folder)) {
      throw new Error('工作树必须位于指定的根目录下且不能放在 Git 元数据目录中。');
    }
    const state = await git.status(repo);
    if (input.token && input.token !== state.token) throw new Error(git.stale);
    let source = state;
    if (input.sourceRoot !== undefined) {
      const tree = treeByRoot(repo,await git.worktrees(repo),input.sourceRoot);
      const checkout = repo.at(tree.root);
      await verifyCheckout(checkout,tree.root,ctx.common);
      source = await git.status(checkout);
      if (source.token !== input.sourceToken) throw new Error(git.stale);
    }
    const baseHead = ref ? ref.head : source.head;
    const baseBranch = input.existing ? '' : ref?.name || source.branch;
    if (!baseHead) throw new Error('当前仓库还没有提交，请先完成首次提交。');
    let sourceRoot = ref ? undefined : source.root;
    if (ref && !ref.remote && !input.existing) {
      const matches = (await git.worktrees(repo)).filter(tree => !tree.bare && !tree.prunable &&
        tree.branch === ref.name && tree.head === ref.head);
      if (matches.length === 1) sourceRoot = matches[0].root;
    }
    const args = input.existing ? [folder,name] : ['--no-track','-b',name,folder,baseHead];
    await repo.read(['worktree','add',...args], {timeout:120000});
    try {
      await origins.remember(this.store,ctx,{root:folder,branch:name,baseHead,baseBranch,sourceRoot,
        existing:!!input.existing,remote:!!ref?.remote,createdAt:Date.now()});
      if (!input.existing) await git.verifyNoUpstream(repo.at(folder),name);
      const binding = await this.makeBinding(ctx,folder,{baseHead,baseBranch});
      if (!binding) throw new Error('未创建独立工作树。');
      return binding;
    } catch (error) {
      throw new Error('工作树已创建并保留在 ' + folder + '，但未绑定对话。\n' + error.message);
    }
  }

  bindingIssue(chat) {
    if (!chat || chat.disbandedAt) return '请选择可用对话后再绑定工作树。';
    if (this.busy(chat.id) || ['queued','running','scheduled'].includes(chat.workflow?.status)) {
      return '请先结束当前任务或交互连接，再切换工作树。';
    }
    if (chat.inputQueue?.length) return '请先处理排队消息，再切换工作树。';
    if (chat.scheduledTasks?.length) return '请先处理定时任务，再切换工作树。';
  }

  ensureBindable(chat) {
    const reason = this.bindingIssue(chat);
    if (reason) throw new Error(reason);
  }

  async bind(ctx,input,created) {
    const {chat,config,repo} = ctx;
    const group = await this.repositoryDirectories(ctx);
    if (!created && !input.root && input.historyId === undefined && ctx.binding && group.some(item=>item.missing)) {
      return this.detach(ctx);
    }
    const index = await visits.catalog(ctx);
    const root = created?.root || input.root || ctx.configuredRoot;
    const tree = typeof root === 'string' && index.find(root);
    if (!tree || tree.bare || tree.prunable) throw new Error('工作树不存在或已失效，请刷新后重新选择。');
    if (input.historyId !== undefined) {
      const record = chat.gitWorktreeHistory?.find(item => item.id === input.historyId &&
        item.repository === origins.repositoryKey(ctx));
      if (!record || index.resolve(record).tree !== tree) throw new Error('历史工作树已移除或身份已改变，请刷新后重新选择。');
      if (input.token) {
        const current = await this.context(ctx);
        if ((await git.status(current.repo)).token !== input.token) throw new Error(git.stale);
      }
    }
    const bindings = await this.bindingsFor(group,chat.gitWorktrees || [],tree.root,index,created);
    if (input.targetToken !== undefined && (await git.status(repo.at(tree.root))).token !== input.targetToken) throw new Error(git.stale);
    const previous = group.map(item => index.previous(item.binding?.root || item.configuredRoot,item.binding));
    const target = index.snapshot(tree);
    if (created?.treeId && created.treeId !== target.treeId) throw new Error(git.stale);
    this.ensureBindable(chat);
    const prefix = [ctx.location.name,ctx.project.directories.length > group.length && repo.paths.basename(ctx.configuredRoot)]
      .filter(Boolean).join(' · ');
    visits.save(this.store,chat,bindings,repo.key,previous,target,prefix);
    this.emit();
    return {ok:true,binding:bindingFor(chat,config)};
  }

  // Preserve the recovery path even if the configured checkout is offline or gone.
  detach(scope) {
    const {chat,binding,location} = scope;
    this.ensureBindable(chat);
    const group = chat.gitWorktrees.filter(item => item.locationId === binding.locationId &&
      (binding.repository ? item.repository === binding.repository : item.configuredRoot === binding.configuredRoot));
    const next = chat.gitWorktrees.filter(item => !group.includes(item));
    const {root,branch,head,treeId,repository,locationId} = binding;
    visits.save(this.store,chat,next,value=>value,[{root,branch,head,treeId,repository,locationId}],null,location.name);
    this.emit();
    return {ok:true};
  }

  async createChat(projectId, choices, source, create) {
    if (!choices?.length) return create(source?.gitWorktrees ? structuredClone(source.gitWorktrees) : []);
    if (!Array.isArray(choices) || choices.length > 12) throw new Error('请选择有效的工作树配置。');
    return this.exclusive(projectId, async () => {
      let bindings = structuredClone(source?.gitWorktrees || []);
      const created = [];
      try {
        const plans = new Map();
        for (const choice of choices) {
          const scope = this.scope({projectId,chatId:source?.id,directory:choice.directory});
          if (!['new','bind','default'].includes(choice.mode)) throw new Error('请选择工作树绑定方式。');
          if (choice.mode === 'default' && !scope.binding) continue;
          const ctx = await this.context(scope,{configured:choice.mode !== 'new'});
          const key = origins.repositoryKey(ctx);
          const root = choice.mode === 'default' ? ctx.configuredRoot : choice.root;
          const prior = plans.get(key);
          if (prior) {
            if (prior.choice.mode === 'new' || choice.mode === 'new' || !root || prior.root !== root) {
              throw new Error('同一位置的同一仓库只能使用一个工作树，请只在其中一个目录设置，其他目录将同步切换。');
            }
            continue;
          }
          plans.set(key,{ctx,choice,root});
        }
        for (const {ctx,choice,root} of plans.values()) {
          const group = await this.repositoryDirectories(ctx);
          const binding = choice.mode === 'new' ? await this.createTree(ctx,choice) : undefined;
          if (binding) created.push(binding.root);
          bindings = await this.bindingsFor(group,bindings,binding?.root || root,await visits.catalog(ctx),binding);
        }
        return create(bindings);
      } catch (error) {
        if (created.length) throw new Error(error.message + '\n已创建的工作树仍保留，可在 Git 面板中绑定或移除：\n' + created.join('\n'));
        throw error;
      }
    });
  }

  async parallel(input) {
    git.confirmed(input);
    const scope = this.scope(input);
    const {project,chat,config,directory} = scope;
    if (chat?.disbandedAt || project.directories.findIndex(dir => dir.locationId === config.locationId) !== directory) {
      throw new Error('请从角色所在位置的首个项目目录创建并行方案。');
    }
    const {plans,goal} = input;
    if (!Array.isArray(plans) || plans.length !== 2 || typeof goal !== 'string' || !goal.trim() || goal.length > 80000) {
      throw new Error('请填写任务目标，并配置两套方案。');
    }
    return this.exclusive(project.id, async () => {
      const ctx = await this.context(scope);
      const names = new Set();
      for (const plan of plans) {
        const role = this.store.get('roles',plan.roleId);
        if (role.enabled === false || !project.roleIds.includes(role.id) || role.locationId !== config.locationId ||
            ['slack-chat','gemini-web'].includes(role.engine)) throw new Error('请为两套方案选择此位置的可用项目角色。');
        if (typeof plan.note !== 'string' || plan.note.length > 4000) throw new Error('每个方案的补充说明最多 4000 个字符。');
        const name = await git.newBranch(ctx.repo,plan.name);
        const folder = folderName(name).toLowerCase();
        if (names.has(folder)) throw new Error('两套方案需要不同的分支和目录名。');
        names.add(folder);
      }
      const current = await git.status(ctx.repo);
      if (current.token !== input.token) throw new Error(git.stale);
      const group = await this.repositoryDirectories(ctx);
      const created = [];
      try {
        for (const plan of plans) {
          const binding = await this.createTree(ctx,{name:plan.name,token:current.token});
          const gitWorktrees = await this.bindingsFor(group,[],binding.root,await visits.catalog(ctx),binding);
          const text = [goal.trim(),plan.note.trim()].filter(Boolean).join('\n\n');
          const result = this.store.createChat({projectId:project.id,name:plan.name,roleIds:[plan.roleId]},
            {gitWorktrees,draft:text});
          created.push({id:result.id,roleId:plan.roleId,text});
        }
        return created;
      } catch (error) {
        if (!created.length) throw error;
        throw new Error('已保留第一套方案的工作树和对话，两套方案均未启动。请检查第二个分支。\n' + error.message);
      } finally { this.emit(); }
    });
  }

  async removalInfo(ctx, tree, input) {
    const {repo} = ctx;
    if (tree.main) throw new Error('不能移除主工作树。');
    if (tree.locked) throw new Error('请先解锁工作树。');
    const occupied = this.occupancy(ctx,tree.root);
    if (occupied.projects.length || occupied.chats.length || occupied.terminals) {
      throw new Error('工作树仍是项目目录、已绑定对话或存在活动终端，请先解除占用。');
    }
    const target = repo.at(tree.root);
    await verifyCheckout(target,tree.root,ctx.common);
    const state = await git.status(target);
    if (state.files.length) throw new Error('工作树有未提交修改，请先提交或贮藏。');
    if (state.token !== input.targetToken) throw new Error(git.stale);
    if (!state.branch) throw new Error('工作树处于分离头指针状态，请先创建分支保存提交。');
    const ignored = await target.read(['ls-files','--others','--ignored','--exclude-standard','--directory','-z']);
    const items = ignored.split('\0').filter(Boolean);
    return {ignored:items.slice(0,25),total:items.length,ignoredToken:git.hash(state.token + '\0' + ignored)};
  }

  async compareTrees(ctx,input) {
    const {repo} = ctx;
    const trees = await git.worktrees(repo);
    const source = treeByRoot(repo,trees,input.sourceRoot);
    if (source.head !== input.sourceHead) throw new Error(git.stale);
    if (input.root) {
      const target = treeByRoot(repo,trees,input.root);
      if (source === target || target.head !== input.targetHead) throw new Error(git.stale);
      return git.compare(repo,target.head,source.head);
    }
    const origin = (await origins.recorded(this.store,ctx,trees)).get(source);
    if (!origin || origin.baseHead !== input.targetHead) throw new Error(git.stale);
    return git.compare(repo,origin.baseHead,source.head,true);
  }

  async treeAction(ctx, input) {
    const {repo} = ctx;
    git.confirmed(input);
    const trees = await git.worktrees(repo);
    const tree = treeByRoot(repo,trees,input.root);
    if (input.action === 'integrate' || input.action === 'integrate-parent') {
      const toParent = input.action === 'integrate-parent';
      const source = treeByRoot(repo,trees,toParent ? input.sourceRoot : repo.folder);
      if (source === tree) throw new Error('请选择其他工作树作为合并目标。');
      const sourceRepo = toParent ? repo.at(source.root) : repo;
      if (toParent) await verifyCheckout(sourceRepo,source.root,ctx.common);
      await verifyCheckout(repo.at(tree.root),tree.root,ctx.common);
      const [from, target] = await Promise.all([git.status(sourceRepo),git.status(repo.at(tree.root))]);
      if (!from.branch || from.token !== (toParent ? input.sourceToken : input.token) || target.token !== input.targetToken) throw new Error(git.stale);
      if (from.files.length) throw new Error('请先提交或贮藏源工作树的修改，再合并到目标分支。');
      if (toParent) {
        const origin = (await origins.recorded(this.store,ctx,trees)).get(source);
        if (origin?.kind !== 'recorded' || !git.oid.test(origin.baseHead) || origin.parentRoot !== tree.root || origin.branch !== from.branch ||
            !target.branch || origin.baseBranch !== target.branch || origin.baseHead !== input.baseHead) {
          throw new Error('无法确认创建时的父工作树和分支，请刷新后核对来源。');
        }
        for (const tip of [from.head,target.head]) {
          if ((await repo.exec(['merge-base','--is-ancestor',origin.baseHead,tip],{accept:[0,1]})).code) {
            throw new Error('分支历史已改变，请先核对来源提交，再手动选择合并目标。');
          }
        }
        if (this.occupancy(ctx,source.root).chats.some(chat => chat.running)) throw new Error('源工作树中有正在运行的对话，请稍后合并。');
      }
      if (this.occupancy(ctx,tree.root).chats.some(chat => chat.running)) throw new Error('目标工作树中有正在运行的对话，请稍后合并。');
      return git.merge(repo.at(tree.root),target,from);
    }
    if (tree.main) throw new Error('不能锁定或移除主工作树。');
    if (input.action === 'worktree-remove') {
      const info = await this.removalInfo(ctx,tree,input);
      if (info.total && info.ignoredToken !== input.ignoredToken) {
        throw new Error('工作树含被 Git 忽略的文件，请重新检查并确认后再移除。');
      }
      const ids = await repo.worktreeIds([tree.root]).catch(() => new Map());
      await repo.read(['worktree','remove',tree.root], {timeout:90000});
      origins.forget(this.store,ctx,tree.root,ids.get(repo.key(tree.root)));
    } else {
      if (input.action === 'worktree-lock' && tree.locked || input.action === 'worktree-unlock' && !tree.locked) throw new Error(git.stale);
      await repo.read(['worktree', input.action === 'worktree-lock' ? 'lock' : 'unlock',tree.root]);
    }
    return {ok:true};
  }

  async rpc(input) {
    if (!input || typeof input !== 'object') throw new Error('请选择 Git 操作。');
    const scope = this.scope(input);
    const {project,chat} = scope;
    const action = input.action;
    if (!readOnly.has(action)) {
      if (chat?.disbandedAt) throw new Error('群聊已解散，工作区只读。');
      return this.exclusive(project.id, async () => {
        if (switching.has(action)) {
          git.confirmed(input);
          if (action === 'bind' || input.bind) this.ensureBindable(chat);
          let ctx;
          try { ctx = await this.context(scope,{configured:action === 'bind'}); }
          catch (error) {
            if (action === 'bind' && scope.binding && !input.root && input.historyId === undefined) return this.detach(scope);
            throw error;
          }
          if (action === 'bind') return this.bind(ctx,input);
          const binding = await this.createTree(ctx,input);
          if (input.bind) {
            try { return await this.bind(ctx,input,binding); }
            catch (error) { throw new Error('工作树已创建并保留在 ' + binding.root + '，但未绑定对话。\n' + error.message); }
          }
          return {ok:true,binding};
        }
        const ctx = await this.context(scope);
        if (!safeDuringTask.has(action) && this.occupancy(ctx,ctx.repo.folder).chats.some(c => c.running)) {
          throw new Error('工作树中有正在运行的对话，请在任务结束后操作。');
        }
        if (['integrate','integrate-parent','worktree-lock','worktree-unlock','worktree-remove'].includes(action)) return this.treeAction(ctx,input);
        return git.mutate(ctx.repo,await git.status(ctx.repo),input);
      });
    }
    const ctx = await this.context(scope,{configured:action === 'trees' && input.configured});
    const {repo} = ctx;
    if (action === 'trees') return this.treeList(ctx);
    if (action === 'removal-info') return this.removalInfo(ctx,treeByRoot(repo,await git.worktrees(repo),input.root),input);
    if (action === 'refs') return git.refs(repo);
    if (action === 'stashes') return git.stashes(repo);
    if (action === 'task') return require('./git-task.cjs').taskDiff(ctx,input);
    if (action === 'diff' && input.scope === 'worktree') return this.compareTrees(ctx,input);
    const state = await git.status(repo);
    if (action === 'log') return state.head ? git.log(repo,{skip:input.skip}) : {commits:[],more:false};
    if (action === 'diff') return git.diff(repo,state,input);
    return {...state, relative:ctx.relative.split(repo.paths.sep).join('/'), folder:ctx.folder,
      configuredRoot:ctx.configuredRoot, chats:this.occupancy(ctx,repo.folder).chats};
  }
}

module.exports = { GitService, mapLimited };
