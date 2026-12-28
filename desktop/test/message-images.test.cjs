const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {MessageImages,candidates,imagePath}=require('../workbench/message-images.cjs');

test('Historical CLI image outputs are recovered from successful copy destinations before temporary generated files',()=>{
  const message={text:'See [record](/D:/project/output/README.md).',activities:[{status:'complete',title:'Get-Item C:/profile/generated_images/task/source.png'},{status:'complete',title:'Copy-Item C:/profile/generated_images/task/source.png -Destination "D:/project/output with spaces/result.png"'},{status:'failed',title:'Copy-Item input.png -Destination D:/project/failed.png'},{status:'complete',title:'Get-Content D:/project/reference.png'}]};
  assert.deepEqual(candidates(message),['D:/project/output with spaces/result.png','C:/profile/generated_images/task/source.png']);
  assert.deepEqual(candidates({text:'![Preview](</D:/project/panel #1.png>)'}),['D:/project/panel #1.png']);
  for(const value of ['https://example.invalid/a.png','data:image/png;base64,test','//server/a.png','file://server/share/a.png','D:/script.exe','D:/vector.svg'])assert.equal(imagePath(value),null);
});

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'relay-message-images-')),project={id:'project',directories:[{locationId:'local',path:root}]},chat={id:'chat',projectId:'project',messages:[]};let decodes=0;
  const store={get:(kind,id)=>{const item=(kind==='chats'?[chat]:[project]).find(x=>x.id===id);if(!item)throw new Error('Missing fixture');return item;}};
  const image={isEmpty:()=>false,getSize:()=>({width:1500,height:600}),resize:()=>image,toPNG:()=>Buffer.from('fixture-thumbnail')};
  const service=new MessageImages({store,nativeImage:{createFromBuffer:()=>{decodes++;return image;}}});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,chat,service,decodes:()=>decodes};
}

test('Image previews deduplicate identical files, cache unchanged images and keep image bytes out of saved history',async t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.root,'output.png'),'fixture-image');fs.writeFileSync(path.join(f.root,'copy.png'),'fixture-image');
  const message={id:'message',kind:'assistant',text:'![Result](output.png) ![Copy](copy.png)'};f.chat.messages.push(message);
  const files=await f.service.list('chat','message');assert.equal(files.length,1);assert.equal(files[0].width,1500);assert(files[0].thumbnail.startsWith('data:image/png;base64,'));assert(!('digest'in files[0]));assert(!JSON.stringify(message).includes('base64'));
  const count=f.decodes();await f.service.list('chat','message');assert.equal(f.decodes(),count);
  fs.writeFileSync(path.join(f.root,'output.png'),'changed-fixture-image');await f.service.list('chat','message');assert(f.decodes()>count);
});

test('Previews allow explicit files outside the root, retain missing paths and never resolve a remote image URL',async t=>{
  const f=fixture(t),outside=fs.mkdtempSync(path.join(os.tmpdir(),'relay-explicit-image-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));const filename=path.join(outside,'outside.png');fs.writeFileSync(filename,'fixture');
  f.chat.messages.push({id:'message',kind:'assistant',imagePaths:[filename],text:'![Remote](https://fixture.invalid/remote.png) ![Missing](missing.png)'});
  const files=await f.service.list('chat','message');assert.equal(files.length,2);assert.equal(files[0].path,fs.realpathSync(filename));assert.equal(files[1].path,path.join(f.root,'missing.png'));assert(files[1].warning);assert(!files[1].thumbnail);await assert.rejects(f.service.list('chat','not-owned'),/\u627e\u4e0d\u5230/);
});

test('Oversized images remain openable without being decoded for a preview',async t=>{
  const f=fixture(t),filename=path.join(f.root,'large.png'),fd=fs.openSync(filename,'w');fs.ftruncateSync(fd,24*1024*1024+1);fs.closeSync(fd);
  f.chat.messages.push({id:'large',kind:'assistant',text:'![Large](large.png)'});const files=await f.service.list('chat','large');assert.equal(files.length,1);assert(files[0].warning);assert(!files[0].thumbnail);assert.equal(f.decodes(),0);
});

test('On-demand image data is scoped to a reply and reports an unavailable original', async t => {
  const f=fixture(t);
  const filename=path.join(f.root,'panel #1.png');
  const bytes=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  fs.writeFileSync(filename,bytes);
  fs.writeFileSync(path.join(f.root,'unreferenced.png'),bytes);
  f.chat.messages.push({id:'message',kind:'assistant',text:'![Fixture](<panel #1.png>)'});
  const [file]=await f.service.list('chat','message');
  const resolved=fs.realpathSync(filename);
  assert.equal(file.path,resolved);
  assert.equal(file.sourcePath,'panel #1.png');
  assert.deepEqual(await f.service.original('chat','message',file.sourcePath), {
    path:resolved, dataUrl:'data:image/png;base64,'+bytes.toString('base64'),
  });
  await assert.rejects(f.service.original('chat','message','unreferenced.png'));
  fs.writeFileSync(filename,'This is not a raster image.');
  assert.deepEqual(await f.service.original('chat','message',file.sourcePath),{unavailable:'format'});
  fs.unlinkSync(filename);
  assert.deepEqual(await f.service.original('chat','message',file.sourcePath),{unavailable:'path'});
});

test('Delivered Markdown images resolve platform absolute paths with spaces and literal hash characters', async t => {
  const f=fixture(t);
  const filename=path.join(f.root,'preview #1.png');
  const bytes=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  fs.writeFileSync(filename,bytes);
  const markdownPath=filename.replaceAll('\\','/');
  const urls=[`<${markdownPath}>`, pathToFileURL(filename).href];
  for (const [index,url] of urls.entries()) {
    const id=String(index);
    f.chat.messages.push({id,kind:'assistant',text:`![Delivered artifact](${url})`});
    const files=await f.service.list('chat',id);
    assert.equal(files.length,1);
    const [file]=files;
    assert.equal(file.path,fs.realpathSync(filename));
    assert.match(file.thumbnail,/^data:image\/png;base64,/);
    assert.equal((await f.service.original('chat',id,file.sourcePath)).path,file.path);
  }
});

test('User images are scoped to unchanged attachments, never links in the prompt', async t => {
  const { root, chat, service } = fixture(t);
  const filename = path.join(root, 'sample.png');
  const other = path.join(root, 'other.png');
  const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  fs.writeFileSync(filename, bytes);
  fs.writeFileSync(other, bytes);
  chat.messages.push({ id: 'input', kind: 'user', text: other, attachments: [
    { path: filename, sizeBytes: bytes.length, modifiedAt: fs.statSync(filename).mtimeMs },
    { path: path.join(root, 'notes.txt') },
  ] });
  const files = await service.list('chat', 'input');
  assert.equal(files.length, 1);
  assert.ok(files[0].thumbnail);
  assert.ok((await service.original('chat', 'input', filename)).dataUrl);
  await assert.rejects(service.original('chat', 'input', other));
  fs.appendFileSync(filename, 'changed');
  assert.deepEqual(await service.original('chat', 'input', filename), { unavailable: 'path' });
});

test('Draft image preview expires when the attachment is removed', async t => {
  const { root, chat, service } = fixture(t);
  const filename = path.join(root, 'draft.png');
  const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  fs.writeFileSync(filename, bytes);
  chat.draftAttachments = [{ path: filename, sizeBytes: bytes.length, modifiedAt: fs.statSync(filename).mtimeMs }];
  assert.ok((await service.original('chat', null, filename)).dataUrl);
  chat.draftAttachments = [];
  await assert.rejects(service.original('chat', null, filename));
});
