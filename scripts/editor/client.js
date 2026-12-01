const $ = (id) => document.getElementById(id);
const category = $('category');
const picker = $('group-picker');
const upload = $('upload');
const groupForm = $('group-form');
const edit = $('edit');
const editForm = $('edit-form');
let library;
let editing;
let objectURL;
let busy = false;

function groupOptions(select, groups, placeholder) {
  select.replaceChildren(new Option(placeholder, ''), ...groups.map(({ title, id }) => new Option(title, id)));
}

function groups() {
  return library.groups[category.value] ?? [];
}

function showGroup() {
  const group = groups().find(({ id }) => id === picker.value);
  for (const name of ['title', 'description', 'reflection']) groupForm.elements.namedItem(name).value = group?.[name] ?? '';
  $('remove-group').hidden = !group;
}

function button(label, callback) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = label;
  control.addEventListener('click', callback);
  return control;
}

function render() {
  const sections = groups();
  const currentGroup = picker.value;
  groupOptions(picker, sections, '新增分组');
  picker.value = sections.some(({ id }) => id === currentGroup) ? currentGroup : '';
  showGroup();
  const selection = upload.elements.group.value;
  groupOptions(upload.elements.group, sections, '其他照片');
  if (sections.some(({ id }) => id === selection)) upload.elements.group.value = selection;
  const list = $('photos');
  list.replaceChildren();
  const photos = library.photos.filter((photo) => photo.category === category.value)
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  if (!photos.length) list.textContent = '这个相册还没有照片。';
  for (const photo of photos) {
    const row = document.createElement('article');
    row.className = 'entry';
    const image = document.createElement('img');
    image.src = photo.src[400].webp;
    image.alt = photo.alt;
    image.loading = 'lazy';
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = photo.title;
    const caption = document.createElement('p');
    const section = sections.find(({ photoIds }) => photoIds.includes(photo.id));
    caption.textContent = [section?.title, photo.takenAt, photo.description].filter(Boolean).join(' · ');
    text.append(title, caption);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(button('编辑', () => {
      editing = photo.id;
      $('edit-notice').textContent = '';
      groupOptions(editForm.elements.group, sections, '其他照片');
      editForm.elements.group.value = section?.id ?? '';
      for (const name of ['title', 'description', 'alt']) editForm.elements.namedItem(name).value = photo[name];
      edit.showModal();
    }), button('移除', () => {
      if (confirm(`从相册移除「${photo.title}」？文件会保存在本地回收目录。`)) submit({action:'remove', id:photo.id});
    }));
    row.append(image, text, actions);
    list.append(row);
  }
}

async function refresh() {
  const res = await fetch('/api/library');
  if (!res.ok) throw new Error('无法读取相册。');
  library = await res.json();
}

async function submit(request, done = () => {}) {
  if (busy) return;
  busy = true;
  $('notice').textContent = '正在保存…';
  document.querySelectorAll('button').forEach((control) => { control.disabled = true; });
  category.disabled = picker.disabled = true;
  try {
    const res = await fetch('/api/library', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({category:category.value, ...request}),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error);
    done();
    await refresh();
    render();
    $('notice').textContent = '已保存到本地相册。';
  } catch (error) {
    $('notice').textContent = error.message;
    if (edit.open) $('edit-notice').textContent = error.message;
  } finally {
    busy = false;
    category.disabled = picker.disabled = false;
    document.querySelectorAll('button').forEach((control) => { control.disabled = false; });
  }
}

category.addEventListener('change', render);
picker.addEventListener('change', showGroup);
$('close-edit').addEventListener('click', () => edit.close());
$('remove-group').addEventListener('click', () => {
  if (confirm('移除这个分组？组内照片会放到「其他照片」。')) submit({action:'remove-group',id:picker.value});
});
groupForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submit({action:'group', id:picker.value, ...Object.fromEntries(new FormData(groupForm))});
});
editForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submit({action:'edit', id:editing, ...Object.fromEntries(new FormData(editForm))}, () => edit.close());
});
function updatePreview() {
  if (objectURL) URL.revokeObjectURL(objectURL);
  const file = upload.elements.file.files[0];
  objectURL = file ? URL.createObjectURL(file) : undefined;
  $('preview').hidden = !objectURL;
  if (objectURL) $('preview').src = objectURL;
  else $('preview').removeAttribute('src');
}
upload.elements.file.addEventListener('change', updatePreview);
upload.addEventListener('submit', (event) => {
  event.preventDefault();
  const {file, ...fields} = Object.fromEntries(new FormData(upload));
  if (file.size > 20 * 1024 * 1024) {
    $('notice').textContent = '单张照片必须小于 20 MB。';
    return;
  }
  const targetCategory = category.value;
  const reader = new FileReader();
  reader.onload = () => submit({action:'upload', category:targetCategory, filename:file.name, image:reader.result.split(',')[1], ...fields}, () => {
    upload.reset();
    updatePreview();
  });
  reader.onerror = () => { $('notice').textContent = '无法读取文件。'; };
  reader.readAsDataURL(file);
});
try {
  await refresh();
  category.replaceChildren(...library.categories.map(({label,slug}) => new Option(label,slug)));
  if (library.categories.some(({slug}) => slug === 'disney')) category.value = 'disney';
  render();
} catch (error) {
  $('notice').textContent = error.message;
}

async function setupPublish() {
  const control = $('publish');
  const status = $('publish-status');
  const response = await fetch('/api/publish');
  if (!response.ok) throw new Error('无法读取发布配置。');
  const { target, publishing } = await response.json();
  $('publish-target').textContent = target
    ? `${target.project} · ${target.branch} · ${target.site}`
    : '首次使用请按 docs/DEPLOY.md 配置本机 Wrangler、Pages 项目和生产分支。';
  if (!target) return;
  if (publishing) {
    status.textContent = '已有发布任务正在执行。';
    setTimeout(() => setupPublish().catch(showPublishError), 3000);
    return;
  }
  control.disabled = false;
  control.onclick = async () => {
    if (!window.confirm(`把当前已保存的整个站点发布到 ${target.site}？`)) return;
    control.disabled = true;
    $('published-link').hidden = true;
    status.textContent = '正在验收、构建并上传，可能需要几分钟…';
    try {
      const result = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: target.project }),
      });
      const data = await result.json();
      if (!result.ok) throw new Error(data.error || '发布失败。');
      status.textContent = 'Cloudflare Pages 已接收部署。';
      $('published-link').href = data.deployment || data.site;
      $('published-link').hidden = false;
    } catch (error) {
      showPublishError(error);
    } finally {
      control.disabled = false;
    }
  };
}

function showPublishError(error) {
  $('publish-status').textContent = error.message;
}

setupPublish().catch(showPublishError);
