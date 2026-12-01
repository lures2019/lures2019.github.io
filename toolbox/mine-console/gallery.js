const repository = "lures2019/lures2019.github.io";
const issueRoot = "https://github.com/" + repository + "/issues";
const repositoryApi = "https://api.github.com/repos/" + repository;
const prefix = "[DriveCueGallery]";
const agreement = "我拥有或已取得这些图片的公开展示授权，并同意在矿安循迹公开图库展示。";
const beginImages = "<!-- DRIVE-CUE-PUBLIC-IMAGES -->";
const endImages = "<!-- /DRIVE-CUE-PUBLIC-IMAGES -->";
const pageSize = 12;
const uuidAsset = /^https:\/\/github\.com\/user-attachments\/assets\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const legacyAsset = /^https:\/\/user-images\.githubusercontent\.com\/\d+\/\d+-[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/;

function allowedAsset(raw) {
  if (typeof raw !== "string" || raw.length > 320 || /[^\x21-\x7e]/.test(raw)) return false;
  if (!uuidAsset.test(raw) && !legacyAsset.test(raw)) return false;
  const parsed = new URL(raw);
  return parsed.href === raw && !parsed.search && !parsed.hash;
}

function attachment(line) {
  let raw = line.trim();
  const markdown = /^!\[[^\[\]<>]{0,200}\]\(([^\s()]+)\)$/.exec(raw);
  if (markdown) raw = markdown[1];
  else if (raw.startsWith("<img ")) {
    // GitHub also generates standalone img elements when users paste an image.
    const tag = /^<img((?:\s+(?:width|height|alt|src)="[^"<>]{0,320}")+)\s*\/?\s*>$/.exec(raw);
    if (!tag) return "";
    const attributes = Array.from(tag[1].matchAll(/\b(width|height|alt|src)="([^"]*)"/g));
    if (new Set(attributes.map((a) => a[1])).size !== attributes.length) return "";
    raw = attributes.find((a) => a[1] === "src")?.[2] || "";
  }
  return allowedAsset(raw) ? raw : "";
}

function parseWork(issue) {
  if (!issue || issue.state !== "open" || issue.pull_request || issue.repository_url !== repositoryApi ||
      !Number.isSafeInteger(issue.number) || issue.number < 1 || typeof issue.title !== "string" ||
      !issue.title.startsWith(prefix) || typeof issue.body !== "string" || issue.body.length > 66000) return null;
  const body = issue.body.replace(/\r\n?/g,"\n").split("\n").map((line) => line.trim());
  const approvals = body.filter((line) => /^- \[[xX ]\] /.test(line) && line.slice(6) === agreement);
  if (approvals.length !== 1 || approvals[0][3].toLowerCase() !== "x") return null;
  const start = body.indexOf(beginImages), end = body.indexOf(endImages);
  if (start < 0 || end <= start || start !== body.lastIndexOf(beginImages) || end !== body.lastIndexOf(endImages)) return null;
  const photos = [...new Set(body.slice(start + 1,end).map(attachment).filter(Boolean))].slice(0,3);
  if (!photos.length) return null;
  const title = issue.title.slice(prefix.length).trim().slice(0,120) || "公开作品";
  const author = typeof issue.user?.login === "string" && /^[a-z\d-]{1,39}$/i.test(issue.user.login) ? issue.user.login : "GitHub 投稿人";
  return {title, number: issue.number, author, photos};
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function workCard(work) {
  const card = node("div", "", "gallery-work");
  const images = node("div", "", "gallery-images");
  for (const [i,src] of work.photos.entries()) {
    const photo = node("img");
    photo.alt = work.title + "，图片 " + (i + 1);
    photo.loading = "lazy";
    photo.referrerPolicy = "no-referrer";
    photo.addEventListener("error", () => {
      const fallback = node("span","附件暂时无法显示，请查看原帖。","gallery-broken");
      fallback.hidden = photo.hidden;
      photo.replaceWith(fallback);
    }, {once:true});
    photo.src = src;
    images.append(photo);
  }
  const heading = node("h3"), link = node("a",work.title);
  link.href = issueRoot + "/" + work.number;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  heading.append(link);
  card.append(images);
  if (work.photos.length > 1) {
    images.classList.add("gallery-flip");
    let selected = 0;
    const paging = node("div","","gallery-photo-pager");
    const back = node("button","上一张","secondary"), forward = node("button","下一张","secondary"), count = node("span");
    count.setAttribute("aria-live","polite");
    function select(index) {
      selected = index;
      Array.from(images.children).forEach((image,i) => {image.hidden = i !== selected;});
      count.textContent = (selected + 1) + " / " + work.photos.length + " 张";
      back.disabled = selected === 0;
      forward.disabled = selected === work.photos.length - 1;
    }
    back.addEventListener("click", () => select(selected - 1));
    forward.addEventListener("click", () => select(selected + 1));
    select(0);
    paging.append(back,count,forward);
    card.append(paging);
  }
  card.append(heading,node("p","@" + work.author + " · 原帖 #" + work.number));
  return card;
}

function initialize() {
  const root = document.getElementById("public-gallery");
  if (!root) return;
  const pick = (id) => root.querySelector("#" + id);
  const status = pick("galleryStatus"), grid = pick("galleryGrid");
  const previous = pick("galleryPrev"), next = pick("galleryNext"), read = pick("galleryRead");
  const edit = pick("gallerySubmit"), agree = pick("galleryAgree"), pager = pick("galleryPager");
  let page = 1, pages = 1, busy = false;

  const template = [
    "将标题中的“作品名称”换成自己的标题，保留 [DriveCueGallery]。公开图片须已授权并完成脱敏。",
    "请本人将下一行的 [ ] 改为 [x] 以明确授权。在下面两行标记之间用 GitHub 的附件按钮添加 1 至 3 张图片，每张附件独占一行；保留标记。",
    "- [ ] " + agreement, "", beginImages, "", endImages
  ].join("\n");
  const submission = issueRoot + "/new?" + new URLSearchParams({title:prefix+" 作品名称",body:template});
  function editState() {
    if (agree.checked) { edit.href = submission; edit.removeAttribute("aria-disabled"); }
    else { edit.removeAttribute("href"); edit.setAttribute("aria-disabled","true"); }
  }
  agree.addEventListener("change", editState);
  editState();
  function controls() {
    previous.disabled = busy || page < 2;
    next.disabled = busy || page >= pages;
    read.disabled = busy;
  }
  async function load(targetPage) {
    if (busy) return;
    busy = true;
    controls();
    status.textContent = "正在读取 GitHub 公开投稿…";
    root.setAttribute("aria-busy","true");
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const params = new URLSearchParams({q:"repo:" + repository + " is:issue is:open in:title DriveCueGallery",sort:"created",order:"desc",per_page:String(pageSize),page:String(targetPage)});
      const resp = await fetch("https://api.github.com/search/issues?" + params, {credentials:"omit",cache:"no-store",signal:controller.signal,headers:{Accept:"application/vnd.github+json"},referrerPolicy:"no-referrer"});
      if (!resp.ok) {
        if ([403,429].includes(resp.status)) {
          const after = Number(resp.headers.get("retry-after")), reset = Number(resp.headers.get("x-ratelimit-reset"));
          const when = after > 0 ? Date.now() + after * 1000 : reset * 1000;
          const hint = Number.isFinite(when) && when > Date.now() && when < Date.now() + 86400000 ? "（可在 " + new Date(when).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"}) + " 后重试）" : "，请稍后重试";
          throw new Error("GitHub 暂时限制了匿名读取" + hint + "，也可打开公开投稿列表。");
        }
        throw new Error("GitHub 返回 HTTP " + resp.status + "，可打开公开投稿列表。");
      }
      const result = await resp.json();
      if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total_count) || result.total_count < 0) throw new Error("GitHub 返回的列表格式异常，可打开公开投稿列表。");
      const works = result.items.slice(0,pageSize).map(parseWork).filter(Boolean);
      grid.replaceChildren(...works.map(workCard));
      page = targetPage;
      pages = Math.max(page,1,Math.ceil(Math.min(1000,result.total_count)/pageSize));
      pick("galleryPage").textContent = "候选帖第 " + page + " / " + pages + " 页";
      pager.hidden = pages < 2;
      read.textContent = "刷新本页";
      status.textContent = (works.length ? "本页展示 " + works.length + " 个已授权作品。" : "本页暂无符合授权和附件要求的作品。") + (result.incomplete_results ? "GitHub 返回了部分搜索结果，可稍后刷新。" : "");
    } catch (err) {
      const reason = err.name === "AbortError" ? "连接超时，可重试或打开公开投稿列表。" : /GitHub/.test(err.message) ? err.message : "网络暂不可用，可重试或打开公开投稿列表。";
      status.textContent = reason + (grid.childElementCount ? " 下方保留上次读取的作品。" : "");
    } finally {
      clearTimeout(timeout);
      busy = false;
      root.removeAttribute("aria-busy");
      controls();
    }
  }
  read.addEventListener("click", () => load(page));
  previous.addEventListener("click", () => load(page-1));
  next.addEventListener("click", () => load(page+1));
  function showGallery() {
    if (location.hash !== "#public-gallery") return;
    if (!root.getClientRects().length) document.querySelector('[data-tab="reports"],button[data-go="reports"]')?.click();
    if (!root.getClientRects().length) return;
    root.focus({preventScroll:true});
    root.scrollIntoView({block:"start"});
  }
  for (const entry of document.querySelectorAll('a[href="#public-gallery"]')) entry.addEventListener("click", () => setTimeout(showGallery,0));
  window.addEventListener("hashchange",showGallery);
  if (location.hash === "#public-gallery") setTimeout(showGallery,0);
}
initialize();
