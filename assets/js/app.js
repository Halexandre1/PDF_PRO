/* =====================================================================
   Editor de PDF PRO · HAlexandre
   ---------------------------------------------------------------------
   Tudo acontece no navegador:
     • pdf-lib  → altera o PDF (girar, mover, texto, imagens, metadados)
     • PDF.js   → desenha as miniaturas e as páginas do editor
   Nenhum arquivo do usuário é enviado pela rede.
   ===================================================================== */
(() => {
    'use strict';

    const APP_VERSION = '4.0.0';
    const HISTORY_LIMIT = 30;                  // passos de desfazer
    const HISTORY_MAX_BYTES = 400 * 1024 * 1024; // teto de memória do histórico
    const A4 = [595.28, 841.89];

    const { PDFDocument, StandardFonts, degrees, rgb } = PDFLib;
    const $ = (id) => document.getElementById(id);
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    /** Erro com mensagem pronta para o usuário. */
    class UserError extends Error {}

    // ------------------------------------------------------------------
    // PDF.js (renderização)
    // ------------------------------------------------------------------
    const PDFJS_BASE = new URL('vendor/pdfjs/', location.href).href;
    const IS_FILE = location.protocol === 'file:';
    let workerReady = null;

    /** No modo arquivo local (file://) o navegador bloqueia Web Workers;
     *  nesse caso o PDF.js roda na própria página (um pouco mais lento). */
    function ensureWorker() {
        if (workerReady) return workerReady;
        if (IS_FILE) {
            workerReady = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = 'vendor/pdfjs/pdf.worker.min.js';
                s.onload = resolve;
                s.onerror = () => reject(new UserError('Não foi possível carregar o PDF.js.'));
                document.head.appendChild(s);
            });
        } else {
            pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
            workerReady = Promise.resolve();
        }
        return workerReady;
    }

    async function openView(bytes, password) {
        await ensureWorker();
        return pdfjsLib.getDocument({
            data: bytes.slice(), // o PDF.js transfere o buffer para o worker; mandamos uma cópia
            password,
            cMapUrl: PDFJS_BASE + 'cmaps/',
            cMapPacked: true,
            standardFontDataUrl: PDFJS_BASE + 'standard_fonts/',
            wasmUrl: PDFJS_BASE + 'wasm/',
            iccUrl: PDFJS_BASE + 'iccs/',
            isEvalSupported: false,
        }).promise;
    }

    /** Libera a memória de um documento do PDF.js. */
    function destroyView(view) {
        if (!view) return;
        try { view.loadingTask.destroy().catch(() => {}); } catch (e) { /* já liberado */ }
    }

    async function renderToCanvas(page, scale) {
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        const task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp });
        await task.promise;
        return canvas;
    }

    // ------------------------------------------------------------------
    // Estado
    // ------------------------------------------------------------------
    const S = {
        doc: null,          // PDFDocument (pdf-lib) — a fonte da verdade
        view: null,         // PDFDocumentProxy (PDF.js) — espelho para desenhar
        sizes: [],          // tamanho exibido (em pt) de cada página
        selected: new Set(),
        anchor: null,       // última página clicada (para Shift+clique)
        focus: 0,
        history: [],
        hIndex: -1,
        busy: false,
        dirty: false,       // alterações ainda não baixadas
        gen: 0,             // geração da renderização (descarta trabalhos antigos)
        dragFrom: null,
    };

    const DOM = {
        home: $('homeView'), work: $('workView'), grid: $('pageGrid'),
        fileInput: $('fileInput'), dropZone: $('dropZone'), dropOverlay: $('dropOverlay'),
        pageCount: $('pageCount'), selCount: $('selCount'),
        fileName: $('fileNameInput'), thumbSize: $('thumbSize'),
        loading: $('loading'), loadingText: $('loadingText'), toasts: $('toasts'),
    };

    // ------------------------------------------------------------------
    // Utilidades
    // ------------------------------------------------------------------
    const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
    const asc = (arr) => [...arr].sort((a, b) => a - b);
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    const isImageFile = (f) => /^image\/(png|jpe?g|webp)$/i.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name);

    function hexToRgb(hex) {
        const n = parseInt(String(hex).replace('#', ''), 16) || 0;
        return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
    }

    /** Descreve índices como intervalos legíveis: [0,1,2,5] → "1-3,6". */
    function describeRanges(indices) {
        const out = [];
        const s = asc(indices);
        for (let i = 0; i < s.length; i++) {
            let j = i;
            while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
            out.push(i === j ? `${s[i] + 1}` : `${s[i] + 1}-${s[j] + 1}`);
            i = j;
        }
        return out.join(',');
    }

    function baseFileName() {
        const raw = DOM.fileName.value.trim().replace(/\.pdf$/i, '');
        const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim();
        return clean || 'documento';
    }

    function downloadBytes(bytes, name) {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    function storage(key, value) {
        try {
            if (value === undefined) return localStorage.getItem(key);
            localStorage.setItem(key, value);
        } catch (e) { /* modo privado ou bloqueado */ }
        return null;
    }

    function friendly(err) {
        if (err instanceof UserError) return err.message;
        console.error(err);
        return 'Ocorreu um erro inesperado: ' + (err && err.message ? err.message : String(err));
    }

    // ------------------------------------------------------------------
    // Interface: carregando, avisos e diálogos
    // ------------------------------------------------------------------
    let loadingTimer = null;
    function showLoading(text) {
        DOM.loadingText.textContent = text || 'Processando...';
        clearTimeout(loadingTimer);
        // Só aparece se a operação demorar: evita "piscar" em ações rápidas.
        loadingTimer = setTimeout(() => { DOM.loading.hidden = false; }, 180);
    }
    function setLoadingText(text) { DOM.loadingText.textContent = text; }
    function hideLoading() { clearTimeout(loadingTimer); DOM.loading.hidden = true; }

    function toast(text, { type = 'ok', action = null, duration = 3500 } = {}) {
        const el = document.createElement('div');
        el.className = 'toast' + (type === 'warn' ? ' warn' : '');
        el.innerHTML = `<svg class="ic"><use href="#i-${type === 'warn' ? 'triangle-exclamation' : 'circle-check'}"/></svg><span></span>`;
        el.querySelector('span').textContent = text;
        if (action) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = action.label;
            b.onclick = () => { dismiss(); action.fn(); };
            el.appendChild(b);
        }
        const dismiss = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
        DOM.toasts.appendChild(el);
        while (DOM.toasts.children.length > 3) DOM.toasts.firstChild.remove();
        setTimeout(dismiss, action ? Math.max(duration, 6000) : duration);
    }

    function openDialog(dlg) {
        return new Promise((resolve) => {
            dlg.returnValue = '';
            dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true });
            dlg.showModal();
        });
    }

    const ICONS = { info: 'circle-info', warn: 'triangle-exclamation', error: 'triangle-exclamation', ok: 'circle-check' };

    /** Diálogo genérico: mensagem, confirmação ou pergunta com campo de texto. */
    async function message({ title = '', text = '', type = 'info', ok = 'Entendi', cancel = null, input = null }) {
        const dlg = $('msgDialog');
        const icon = $('msgIcon');
        icon.className = 'dialog-icon ' + (type === 'info' ? '' : type);
        icon.innerHTML = `<svg class="ic"><use href="#i-${ICONS[type] || ICONS.info}"/></svg>`;
        $('msgTitle').textContent = title;
        $('msgTitle').hidden = !title;
        $('msgText').textContent = text;
        $('msgOk').textContent = ok;
        $('msgOk').className = 'btn ' + (type === 'error' && cancel ? 'btn-danger' : 'btn-primary');
        $('msgCancel').hidden = !cancel;
        if (cancel) $('msgCancel').textContent = cancel;
        const wrap = $('msgInputWrap');
        const field = $('msgInput');
        wrap.hidden = !input;
        if (input) {
            $('msgInputLabel').textContent = input.label || '';
            field.type = input.type || 'text';
            field.value = input.value ?? '';
            field.min = input.min ?? '';
            field.max = input.max ?? '';
            setTimeout(() => { field.focus(); field.select(); }, 30);
        }
        const result = await openDialog(dlg);
        if (input) return result === 'ok' ? field.value.trim() : null;
        return result === 'ok';
    }
    const alertMsg = (text, type = 'info', title = '') => message({ text, type, title });
    const confirmMsg = (opts) => message({ ok: 'Continuar', cancel: 'Cancelar', ...opts });

    // ------------------------------------------------------------------
    // Execução segura (uma operação por vez) e histórico
    // ------------------------------------------------------------------
    async function run(label, fn) {
        if (S.busy) return;
        S.busy = true;
        showLoading(label);
        try {
            await fn();
        } catch (err) {
            hideLoading();
            await alertMsg(friendly(err), 'error', 'Não foi possível concluir');
        } finally {
            S.busy = false;
            hideLoading();
            updateUI();
        }
    }

    function pushHistory(bytes) {
        S.history = S.history.slice(0, S.hIndex + 1);
        S.history.push(bytes);
        let total = S.history.reduce((n, b) => n + b.byteLength, 0);
        while (S.history.length > 1 && (S.history.length > HISTORY_LIMIT || total > HISTORY_MAX_BYTES)) {
            total -= S.history.shift().byteLength;
        }
        S.hIndex = S.history.length - 1;
    }

    /** Salva o estado atual do pdf-lib no histórico e redesenha a visualização. */
    async function commit({ selection = [], flash = [], focus = null, message: msg = null, undoable = true } = {}) {
        setLoadingText('Atualizando visualização...');
        const bytes = await S.doc.save();
        // O pdf-lib perde desenhos feitos numa página depois de um save() no mesmo
        // objeto; recarregar a partir dos bytes salvos mantém o estado consistente.
        S.doc = await PDFDocument.load(bytes, { updateMetadata: false });
        pushHistory(bytes);
        S.dirty = true;
        await renderGrid(bytes, { selection, flash, focus });
        if (msg) toast(msg, undoable && S.hIndex > 0 ? { action: { label: 'Desfazer', fn: undo } } : {});
    }

    function undo() {
        if (S.hIndex <= 0) return;
        run('Desfazendo...', async () => {
            S.hIndex--;
            await restore(S.history[S.hIndex]);
            toast('Ação desfeita');
        });
    }
    function redo() {
        if (S.hIndex >= S.history.length - 1) return;
        run('Refazendo...', async () => {
            S.hIndex++;
            await restore(S.history[S.hIndex]);
            toast('Ação refeita');
        });
    }
    async function restore(bytes) {
        S.doc = await PDFDocument.load(bytes, { updateMetadata: false });
        S.dirty = true;
        await renderGrid(bytes, { selection: [] });
    }

    // ------------------------------------------------------------------
    // Grade de miniaturas (renderização sob demanda)
    // ------------------------------------------------------------------
    const thumbQueue = [];
    let thumbActive = 0;
    const observer = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            observer.unobserve(e.target);
            thumbQueue.push(e.target);
        }
        pumpThumbs();
    }, { rootMargin: '600px 0px' });

    function pumpThumbs() {
        while (thumbActive < 3 && thumbQueue.length) {
            const el = thumbQueue.shift();
            thumbActive++;
            drawThumb(el).finally(() => { thumbActive--; pumpThumbs(); });
        }
    }

    async function drawThumb(el) {
        const gen = Number(el.dataset.gen);
        if (gen !== S.gen || !S.view) return;
        const index = Number(el.dataset.index);
        try {
            const page = await S.view.getPage(index + 1);
            const base = page.getViewport({ scale: 1 });
            const cssWidth = Math.max(el.clientWidth, 120);
            const scale = (cssWidth * Math.min(window.devicePixelRatio || 1, 2)) / base.width;
            const canvas = await renderToCanvas(page, scale);
            if (gen !== S.gen) return;
            el.querySelector('canvas')?.remove();
            el.prepend(canvas);
            el.classList.remove('loading');
            el.dataset.w = cssWidth;
        } catch (err) {
            if (gen === S.gen) console.warn('Falha ao desenhar a página', index + 1, err);
        }
    }

    async function renderGrid(bytes, { selection = [], flash = [], focus = null } = {}) {
        const gen = ++S.gen;
        thumbQueue.length = 0;
        observer.disconnect();
        const old = S.view;
        S.view = await openView(bytes);
        destroyView(old);

        const count = S.view.numPages;
        S.sizes = await Promise.all(range(0, count).map(async (i) => {
            const vp = (await S.view.getPage(i + 1)).getViewport({ scale: 1 });
            return { w: vp.width, h: vp.height };
        }));
        if (gen !== S.gen) return;

        S.selected = new Set(selection.filter(i => i < count));
        S.focus = Math.min(focus ?? (selection.length ? Math.min(...selection) : Math.min(S.focus, count - 1)), count - 1);
        S.anchor = null;
        const flashSet = new Set(flash);

        const frag = document.createDocumentFragment();
        for (let i = 0; i < count; i++) frag.appendChild(createCard(i, gen, flashSet.has(i)));
        DOM.grid.replaceChildren(frag);
        DOM.grid.querySelectorAll('.thumb').forEach(t => observer.observe(t));

        const first = flash.length ? DOM.grid.children[Math.min(...flash)] : null;
        if (first) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        updateUI();
    }

    function createCard(i, gen, flash) {
        const { w, h } = S.sizes[i];
        const card = document.createElement('div');
        card.className = 'page-card' + (flash ? ' flash' : '');
        card.dataset.index = i;
        card.setAttribute('role', 'option');
        card.tabIndex = i === S.focus ? 0 : -1;
        card.draggable = true;
        card.setAttribute('aria-label', `Página ${i + 1}`);
        card.innerHTML = `
            <div class="thumb loading" style="aspect-ratio:${w} / ${h}" data-index="${i}" data-gen="${gen}">
                <span class="check" aria-hidden="true"><svg class="ic"><use href="#i-circle-check"/></svg></span>
                <div class="actions">
                    <button type="button" class="mini-btn" data-act="view" title="Visualizar" aria-label="Visualizar página ${i + 1}" tabindex="-1"><svg class="ic"><use href="#i-eye"/></svg></button>
                    <button type="button" class="mini-btn" data-act="rotate" title="Girar +90°" aria-label="Girar página ${i + 1}" tabindex="-1"><svg class="ic"><use href="#i-arrow-rotate-right"/></svg></button>
                    <button type="button" class="mini-btn" data-act="edit" title="Adicionar texto ou assinatura" aria-label="Editar página ${i + 1}" tabindex="-1"><svg class="ic"><use href="#i-pen-nib"/></svg></button>
                    <button type="button" class="mini-btn danger" data-act="delete" title="Excluir página" aria-label="Excluir página ${i + 1}" tabindex="-1"><svg class="ic"><use href="#i-trash-can"/></svg></button>
                </div>
                <div class="moves">
                    <button type="button" class="mini-btn" data-act="left" title="Mover para trás" aria-label="Mover página ${i + 1} para trás" tabindex="-1" ${i === 0 ? 'disabled' : ''}><svg class="ic"><use href="#i-arrow-left"/></svg></button>
                    <button type="button" class="mini-btn" data-act="right" title="Mover para frente" aria-label="Mover página ${i + 1} para frente" tabindex="-1" ${i === S.sizes.length - 1 ? 'disabled' : ''}><svg class="ic"><use href="#i-arrow-right"/></svg></button>
                </div>
            </div>
            <div class="label">${i + 1}</div>`;
        return card;
    }

    // ------------------------------------------------------------------
    // Estado dos botões e da seleção
    // ------------------------------------------------------------------
    function updateUI() {
        const has = !!S.doc;
        const count = S.sizes.length;
        const sel = S.selected.size;

        DOM.grid.querySelectorAll('.page-card').forEach((card) => {
            const i = Number(card.dataset.index);
            const on = S.selected.has(i);
            card.classList.toggle('selected', on);
            card.setAttribute('aria-selected', on);
            card.tabIndex = i === S.focus ? 0 : -1;
        });
        DOM.grid.classList.toggle('has-selection', sel > 0);

        DOM.pageCount.textContent = plural(count, 'página', 'páginas');
        DOM.selCount.textContent = sel ? `· ${plural(sel, 'selecionada', 'selecionadas')}` : '';

        document.querySelectorAll('.tool[data-need="sel"]').forEach(b => { b.disabled = !has || sel === 0; });
        document.querySelectorAll('.tool[data-need="one"]').forEach(b => { b.disabled = !has || sel !== 1; });
        $('reverseButton').disabled = !has || count < 2;
        $('selectAllButton').disabled = !has || sel === count;
        $('clearSelButton').disabled = sel === 0;
        $('undoButton').disabled = S.hIndex <= 0;
        $('redoButton').disabled = S.hIndex >= S.history.length - 1;
        $('rotateLeftButton').title = sel ? `Girar ${plural(sel, 'página', 'páginas')} 90° à esquerda (Shift+R)` : 'Selecione páginas para girar';
        $('rotateRightButton').title = sel ? `Girar ${plural(sel, 'página', 'páginas')} 90° à direita (R)` : 'Selecione páginas para girar';
    }

    function setSelection(indices, { focus } = {}) {
        S.selected = new Set(indices);
        if (focus !== undefined) S.focus = focus;
        updateUI();
    }

    function toggleSelect(i, shift) {
        if (shift && S.anchor !== null) {
            const [a, b] = [Math.min(S.anchor, i), Math.max(S.anchor, i)];
            range(a, b + 1).forEach(k => S.selected.add(k));
        } else {
            S.selected.has(i) ? S.selected.delete(i) : S.selected.add(i);
            S.anchor = i;
        }
        S.focus = i;
        updateUI();
    }

    function focusCard(i) {
        const count = S.sizes.length;
        if (!count) return;
        S.focus = Math.max(0, Math.min(count - 1, i));
        updateUI();
        const card = DOM.grid.children[S.focus];
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: 'nearest' });
    }

    function showWork(on) {
        DOM.home.hidden = on;
        DOM.work.hidden = !on;
        document.body.classList.toggle('working', on);
        window.scrollTo(0, 0);
    }

    // ------------------------------------------------------------------
    // Importação de arquivos (PDF e imagens)
    // ------------------------------------------------------------------
    /** Converte uma imagem para algo que o pdf-lib aceita. JPG é redesenhado
     *  para respeitar a orientação EXIF das fotos de celular; WEBP vira PNG. */
    async function imageToEmbeddable(file) {
        const bitmap = await createImageBitmap(file).catch(() => {
            throw new UserError(`Não foi possível ler a imagem "${file.name}".`);
        });
        const width = bitmap.width;
        const height = bitmap.height;
        const isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
        if (isPng) {
            bitmap.close();
            return { bytes: new Uint8Array(await file.arrayBuffer()), format: 'png', width, height };
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        const isWebp = file.type === 'image/webp' || /\.webp$/i.test(file.name);
        if (!isWebp) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const mime = isWebp ? 'image/png' : 'image/jpeg';
        const blob = await new Promise(r => canvas.toBlob(r, mime, 0.92));
        return { bytes: new Uint8Array(await blob.arrayBuffer()), format: isWebp ? 'png' : 'jpg', width, height };
    }

    async function embedImage(doc, data) {
        try {
            return data.format === 'png' ? await doc.embedPng(data.bytes) : await doc.embedJpg(data.bytes);
        } catch (e) {
            throw new UserError('Formato de imagem não suportado. Use PNG ou JPG.');
        }
    }

    async function appendImagePage(file) {
        const data = await imageToEmbeddable(file);
        const img = await embedImage(S.doc, data);
        const [pw, ph] = data.width > data.height ? [A4[1], A4[0]] : A4;
        const margin = 20;
        const s = Math.min((pw - 2 * margin) / data.width, (ph - 2 * margin) / data.height);
        const w = data.width * s;
        const h = data.height * s;
        const page = S.doc.addPage([pw, ph]);
        page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
    }

    /** Lê um PDF com pdf-lib. PDFs com restrições de segurança (criptografados
     *  sem senha de abertura) podem ser importados como imagem, com aviso. */
    async function loadPdfSource(file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
            return await PDFDocument.load(bytes, { updateMetadata: false });
        } catch (err) {
            const encrypted = (err && err.constructor && err.constructor.name === 'EncryptedPDFError') || /encrypt/i.test(err && err.message);
            if (!encrypted) throw new UserError(`"${file.name}" não parece ser um PDF válido ou está corrompido.`);
            return await rasterizeProtectedPdf(file, bytes);
        }
    }

    async function rasterizeProtectedPdf(file, bytes) {
        let view;
        try {
            view = await openView(bytes);
        } catch (err) {
            if (err && err.name === 'PasswordException') {
                throw new UserError(`"${file.name}" exige senha para abrir. Remova a senha no programa de origem e tente de novo.`);
            }
            throw new UserError(`"${file.name}" não pôde ser lido.`);
        }
        hideLoading();
        const ok = await confirmMsg({
            type: 'warn',
            title: 'PDF com restrições de segurança',
            text: `"${file.name}" está protegido contra edição. Ele pode ser importado convertendo cada página em imagem de alta qualidade, mas o texto deixará de ser selecionável.\n\nDeseja importar assim mesmo?`,
            ok: 'Importar como imagem',
        });
        DOM.loading.hidden = false;
        if (!ok) { destroyView(view); throw new UserError(`"${file.name}" não foi importado.`); }
        const out = await PDFDocument.create();
        for (let i = 1; i <= view.numPages; i++) {
            setLoadingText(`Convertendo "${file.name}" · página ${i} de ${view.numPages}`);
            const page = await view.getPage(i);
            const vp = page.getViewport({ scale: 1 });
            const canvas = await renderToCanvas(page, 2.2); // ~160 dpi
            const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9));
            const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
            out.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
            page.cleanup();
        }
        destroyView(view);
        return out;
    }

    async function addFiles(fileList) {
        const all = Array.from(fileList || []);
        const files = all.filter(f => isPdfFile(f) || isImageFile(f));
        if (!files.length) {
            if (all.length) alertMsg('Formato não suportado. Envie arquivos PDF, JPG, PNG ou WEBP.', 'warn');
            return;
        }
        await run('Lendo arquivos...', async () => {
            const wasEmpty = !S.doc;
            if (wasEmpty) S.doc = await PDFDocument.create();
            const start = S.doc.getPageCount();
            const errors = [];
            for (const f of files) {
                setLoadingText(`Lendo "${f.name}"...`);
                try {
                    if (isPdfFile(f)) {
                        const src = await loadPdfSource(f);
                        const pages = await S.doc.copyPages(src, src.getPageIndices());
                        pages.forEach(p => S.doc.addPage(p));
                        if (wasEmpty && start === 0 && !S.doc.getTitle() && src.getTitle()) S.doc.setTitle(src.getTitle());
                    } else {
                        await appendImagePage(f);
                    }
                } catch (err) {
                    errors.push(friendly(err));
                }
            }
            const added = S.doc.getPageCount() - start;
            if (!added) {
                if (wasEmpty) S.doc = null;
                throw new UserError(errors.join('\n') || 'Nenhuma página foi adicionada.');
            }
            if (wasEmpty) {
                const first = files[0].name.replace(/\.[^.]+$/, '');
                DOM.fileName.value = files.length > 1 ? `${first}_combinado` : `${first}_editado`;
                showWork(true);
            }
            await commit({
                flash: wasEmpty ? [] : range(start, start + added),
                message: wasEmpty ? null : `${plural(added, 'página adicionada', 'páginas adicionadas')}`,
            });
            if (errors.length) {
                hideLoading();
                await alertMsg(errors.join('\n'), 'warn', 'Alguns arquivos não foram importados');
            }
        });
    }

    function pickFiles() {
        if (!S.busy) DOM.fileInput.click();
    }

    function pickOne(accept) {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = accept;
            input.onchange = () => resolve(input.files[0] || null);
            input.addEventListener('cancel', () => resolve(null));
            input.click();
        });
    }

    // ------------------------------------------------------------------
    // Operações de organização
    // ------------------------------------------------------------------
    const selectedList = () => asc(S.selected);

    function rotate(indices, angle) {
        if (!indices.length) return;
        run('Girando...', async () => {
            indices.forEach((i) => {
                const page = S.doc.getPage(i);
                const next = (((page.getRotation().angle + angle) % 360) + 360) % 360;
                page.setRotation(degrees(next));
            });
            await commit({ selection: [...S.selected], focus: S.focus });
        });
    }

    /** Reordena o documento: order[k] = índice antigo que vai para a posição k. */
    function applyOrder(order) {
        const pages = S.doc.getPages();
        for (let i = pages.length - 1; i >= 0; i--) S.doc.removePage(i);
        order.forEach((old, k) => S.doc.insertPage(k, pages[old]));
        const newIndex = new Map(order.map((old, k) => [old, k]));
        return (i) => newIndex.get(i);
    }

    function movePage(from, to) {
        const count = S.sizes.length;
        if (from === to || to < 0 || to >= count) return;
        run('Movendo...', async () => {
            const order = range(0, count);
            order.splice(to, 0, order.splice(from, 1)[0]);
            const map = applyOrder(order);
            await commit({ selection: [...S.selected].map(map), focus: to, flash: [to] });
            DOM.grid.children[to]?.focus({ preventScroll: true });
        });
    }

    function reverse() {
        const count = S.sizes.length;
        const sel = selectedList();
        const subset = sel.length >= 2 ? sel : range(0, count);
        run('Invertendo...', async () => {
            const order = range(0, count);
            const reversed = [...subset].reverse();
            subset.forEach((pos, k) => { order[pos] = reversed[k]; });
            applyOrder(order);
            await commit({ selection: sel, message: sel.length >= 2 ? 'Ordem das selecionadas invertida' : 'Ordem do documento invertida' });
        });
    }

    async function removePages(indices) {
        if (!indices.length) return;
        if (indices.length >= S.sizes.length) {
            const ok = await confirmMsg({ type: 'warn', title: 'Excluir todas as páginas?', text: 'O documento ficará vazio e será fechado.', ok: 'Excluir e fechar' });
            if (ok) closeDocument(true);
            return;
        }
        run('Excluindo...', async () => {
            [...indices].sort((a, b) => b - a).forEach(i => S.doc.removePage(i));
            const first = Math.min(...indices);
            await commit({ focus: Math.min(first, S.doc.getPageCount() - 1), message: `${plural(indices.length, 'página excluída', 'páginas excluídas')}` });
        });
    }

    function duplicate(indices) {
        run('Duplicando...', async () => {
            let offset = 0;
            const copies = [];
            for (const i of asc(indices)) {
                const idx = i + offset;
                const [copy] = await S.doc.copyPages(S.doc, [idx]);
                S.doc.insertPage(idx + 1, copy);
                copies.push(idx + 1);
                offset++;
            }
            await commit({ flash: copies, message: `${plural(copies.length, 'página duplicada', 'páginas duplicadas')}` });
        });
    }

    function extract(indices) {
        run('Extraindo...', async () => {
            const out = await PDFDocument.create();
            const pages = await out.copyPages(S.doc, asc(indices));
            pages.forEach(p => out.addPage(p));
            stampMetadata(out);
            downloadBytes(await out.save(), `${baseFileName()}_paginas_${describeRanges(indices)}.pdf`);
            toast(`${plural(indices.length, 'página extraída', 'páginas extraídas')} para um novo PDF`);
        });
    }

    async function replacePage(index) {
        const file = await pickOne('application/pdf,.pdf');
        if (!file) return;
        run('Substituindo...', async () => {
            const src = await loadPdfSource(file);
            let n = 1;
            if (src.getPageCount() > 1) {
                hideLoading();
                const answer = await message({
                    title: 'Qual página usar?',
                    text: `"${file.name}" tem ${src.getPageCount()} páginas.`,
                    ok: 'Substituir', cancel: 'Cancelar',
                    input: { label: `Número da página (1 a ${src.getPageCount()})`, type: 'number', value: '1', min: 1, max: src.getPageCount() },
                });
                if (answer === null) return;
                n = parseInt(answer, 10);
                if (!(n >= 1 && n <= src.getPageCount())) throw new UserError('Número de página inválido.');
            }
            const [copy] = await S.doc.copyPages(src, [n - 1]);
            S.doc.removePage(index);
            S.doc.insertPage(index, copy);
            await commit({ selection: [index], flash: [index], message: `Página ${index + 1} substituída` });
        });
    }

    function insertBlank() {
        const sel = selectedList();
        const after = sel.length ? sel[sel.length - 1] : S.sizes.length - 1;
        run('Inserindo página...', async () => {
            const { w, h } = S.sizes[after];  // mesmo tamanho e orientação exibidos
            S.doc.insertPage(after + 1, [w, h]);
            await commit({ flash: [after + 1], focus: after + 1, message: `Página em branco inserida na posição ${after + 2}` });
        });
    }

    // ------------------------------------------------------------------
    // Edição: marca d'água, numeração e propriedades
    // ------------------------------------------------------------------
    /** Desenha texto a partir de coordenadas da página como ela aparece na tela
     *  (origem no canto superior esquerdo). Funciona com páginas giradas e com
     *  MediaBox/CropBox que não começam em 0,0. */
    function drawTextOnScreen(page, vp, text, { x, y, size, font, color, opacity = 1, angle = 0 }) {
        const [px, py] = vp.convertToPdfPoint(x, y);
        page.drawText(text, { x: px, y: py, size, font, color, opacity, rotate: degrees(vp.rotation + angle) });
    }

    async function screenViewport(i) {
        return (await S.view.getPage(i + 1)).getViewport({ scale: 1 });
    }

    async function watermarkFlow() {
        const dlg = $('watermarkDialog');
        const form = $('watermarkForm');
        const sel = S.selected.size;
        dlg.querySelector('[data-selcount]').textContent = sel;
        form.scope[1].disabled = sel === 0;
        form.scope[sel ? 1 : 0].checked = true;
        const saved = storage('pdf-pro-watermark');
        if (saved && !form.text.value) form.text.value = saved;
        if ((await openDialog(dlg)) !== 'ok') return;
        const text = form.text.value.trim();
        if (!text) return;
        storage('pdf-pro-watermark', text);
        const opts = {
            text,
            angle: Number(form.angle.value),
            color: hexToRgb(form.color.value),
            opacity: Number(form.opacity.value) / 100,
            scale: Number(form.scale.value) / 100,
            targets: form.scope.value === 'sel' ? selectedList() : range(0, S.sizes.length),
        };
        run("Aplicando marca d'água...", async () => {
            const font = await S.doc.embedFont(StandardFonts.HelveticaBold);
            const bad = new Set();
            const safe = sanitize(font, opts.text, bad);
            const a = (opts.angle * Math.PI) / 180;
            const cos = Math.cos(a), sin = Math.sin(a);
            const c = Math.abs(cos), s = Math.abs(sin);
            const tw1 = font.widthOfTextAtSize(safe, 1);
            const CAP = 0.72; // altura das maiúsculas da Helvetica, em relação ao tamanho
            for (const i of opts.targets) {
                const vp = await screenViewport(i);
                const W = vp.width, H = vp.height;
                // Maior tamanho em que o texto girado cabe na página (com 10% de folga)
                let size = Math.min(0.9 * W / (tw1 * c + CAP * s), 0.9 * H / (tw1 * s + CAP * c), Math.min(W, H) * 0.3);
                size *= opts.scale;
                const tw = tw1 * size, cap = CAP * size;
                // Ponto inicial para que o CENTRO do texto fique no centro da página
                const x = W / 2 - cos * tw / 2 + sin * cap / 2;
                const y = H / 2 + sin * tw / 2 + cos * cap / 2;
                drawTextOnScreen(S.doc.getPage(i), vp, safe, { x, y, size, font, color: opts.color, opacity: opts.opacity, angle: opts.angle });
            }
            await commit({ selection: [...S.selected], message: `Marca d'água aplicada em ${plural(opts.targets.length, 'página', 'páginas')}` });
            if (bad.size) await alertMsg(`Alguns caracteres não existem nas fontes padrão do PDF e foram trocados por "?": ${[...bad].join(' ')}`, 'warn');
        });
    }

    async function numbersFlow() {
        const dlg = $('numbersDialog');
        const form = $('numbersForm');
        form.firstPage.max = S.sizes.length;
        if ((await openDialog(dlg)) !== 'ok') return;
        const firstPage = Math.max(1, Math.min(S.sizes.length, parseInt(form.firstPage.value, 10) || 1));
        const startAt = Math.max(0, parseInt(form.startAt.value, 10) || 0);
        const size = Math.max(6, Math.min(48, parseInt(form.size.value, 10) || 10));
        const format = form.format.value;
        const pos = form.pos.value;
        const color = hexToRgb(form.color.value);
        run('Numerando...', async () => {
            const font = await S.doc.embedFont(StandardFonts.Helvetica);
            const count = S.sizes.length;
            const total = startAt + (count - firstPage);
            const margin = 28; // ~1 cm
            for (let i = firstPage - 1; i < count; i++) {
                const n = startAt + (i - (firstPage - 1));
                const label = format.replace('{n}', n).replace('{t}', total);
                const vp = await screenViewport(i);
                const tw = font.widthOfTextAtSize(label, size);
                const x = pos[1] === 'l' ? margin : pos[1] === 'r' ? vp.width - margin - tw : (vp.width - tw) / 2;
                const y = pos[0] === 't' ? margin + size * 0.72 : vp.height - margin;
                drawTextOnScreen(S.doc.getPage(i), vp, label, { x, y, size, font, color });
            }
            await commit({ selection: [...S.selected], message: `${plural(count - firstPage + 1, 'página numerada', 'páginas numeradas')}` });
        });
    }

    async function propsFlow() {
        const dlg = $('propsDialog');
        const f = $('propsForm');
        f.title.value = S.doc.getTitle() || '';
        f.author.value = S.doc.getAuthor() || '';
        f.subject.value = S.doc.getSubject() || '';
        f.keywords.value = S.doc.getKeywords() || '';
        if ((await openDialog(dlg)) !== 'ok') return;
        run('Salvando propriedades...', async () => {
            S.doc.setTitle(f.title.value.trim(), { showInWindowTitleBar: !!f.title.value.trim() });
            S.doc.setAuthor(f.author.value.trim());
            S.doc.setSubject(f.subject.value.trim());
            S.doc.setKeywords(f.keywords.value.split(',').map(k => k.trim()).filter(Boolean));
            await commit({ selection: [...S.selected], message: 'Propriedades atualizadas' });
        });
    }

    function sanitize(font, str, bad) {
        let out = '';
        for (const ch of Array.from(str)) {
            try { font.encodeText(ch); out += ch; }
            catch (e) { out += '?'; bad.add(ch); }
        }
        return out;
    }

    function stampMetadata(doc) {
        doc.setProducer('Editor de PDF PRO ' + APP_VERSION + ' (pdf-lib)');
        doc.setCreator('Editor de PDF PRO');
        doc.setModificationDate(new Date());
    }

    function download() {
        if (!S.doc) return;
        run('Gerando o PDF...', async () => {
            stampMetadata(S.doc);
            const name = baseFileName() + '.pdf';
            const bytes = await S.doc.save();
            S.doc = await PDFDocument.load(bytes, { updateMetadata: false });
            downloadBytes(bytes, name);
            S.dirty = false;
            toast(`Download de "${name}" iniciado`);
        });
    }

    async function closeDocument(force = false) {
        if (!force && S.dirty) {
            const ok = await confirmMsg({ type: 'warn', title: 'Fechar o documento?', text: 'Há alterações que ainda não foram baixadas e serão perdidas.', ok: 'Fechar sem baixar' });
            if (!ok) return;
        }
        S.gen++;
        observer.disconnect();
        destroyView(S.view);
        Object.assign(S, { doc: null, view: null, sizes: [], selected: new Set(), anchor: null, focus: 0, history: [], hIndex: -1, dirty: false });
        DOM.grid.replaceChildren();
        showWork(false);
        updateUI();
    }

    // ------------------------------------------------------------------
    // Visualizador de página
    // ------------------------------------------------------------------
    const Viewer = {
        index: 0,
        token: 0,
        async open(i) {
            this.index = i;
            const dlg = $('viewerDialog');
            if (!dlg.open) dlg.showModal();
            const token = ++this.token;
            const count = S.sizes.length;
            $('vwLabel').textContent = `Página ${i + 1} de ${count}`;
            $('vwPrev').disabled = i === 0;
            $('vwNext').disabled = i >= count - 1;
            const body = $('vwBody');
            const page = await S.view.getPage(i + 1);
            const vp = page.getViewport({ scale: 1 });
            const fit = Math.min((body.clientWidth - 40) / vp.width, (body.clientHeight - 32) / vp.height, 3);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const canvas = await renderToCanvas(page, fit * dpr);
            if (token !== this.token) return;
            canvas.style.width = `${vp.width * fit}px`;
            canvas.style.height = `${vp.height * fit}px`;
            body.replaceChildren(canvas);
        },
        close() { $('viewerDialog').close(); },
    };

    // ------------------------------------------------------------------
    // Editor de texto e imagens (assinaturas, selos, logotipos)
    // ------------------------------------------------------------------
    const ED = {};
    const Editor = {
        isOpen: false,
        page: 0,
        scale: 1,
        vp1: null,
        boxes: [],
        els: new Map(),
        active: null,
        nextId: 1,
        renderTask: null,
        renderToken: 0,
        PAD: 4,
        LH: 1.2,
        BASELINE: { helv: 0.9465, times: 0.9375, courier: 0.8665 },
        FONTS: {
            helv: 'Arial, Helvetica, sans-serif',
            times: "'Times New Roman', Times, serif",
            courier: "'Courier New', Courier, monospace",
        },
        defaults: { size: 16, color: '#000000', spacing: 0, family: 'helv', bold: false, italic: false },

        init() {
            ['editor', 'edBar', 'edScroll', 'edPage', 'edCanvasHost', 'edLayer', 'floatBar', 'edPrev', 'edNext',
                'edPageLabel', 'edZoomIn', 'edZoomOut', 'edZoomLabel', 'edFit', 'edCancel', 'edApply', 'edAddText',
                'edAddImage', 'edImageInput', 'fbColor', 'fbSwatch', 'fbSize', 'fbSp', 'fbSizeUp', 'fbSizeDown',
                'fbSpUp', 'fbSpDown', 'fbFont', 'fbBold', 'fbItalic', 'fbDelete', 'fbAllPages', 'fbOpacity']
                .forEach(id => { ED[id] = $(id); });

            ED.edPrev.onclick = () => this.goToPage(this.page - 1);
            ED.edNext.onclick = () => this.goToPage(this.page + 1);
            ED.edZoomIn.onclick = () => this.setZoom(this.scale + 0.25);
            ED.edZoomOut.onclick = () => this.setZoom(this.scale - 0.25);
            ED.edFit.onclick = () => this.setZoom(this.fitScale());
            ED.edCancel.onclick = () => this.cancel();
            ED.edApply.onclick = () => this.apply();
            ED.edAddText.onclick = () => this.addTextAtView();
            ED.edAddImage.onclick = () => ED.edImageInput.click();
            ED.edImageInput.onchange = () => {
                const f = ED.edImageInput.files[0];
                ED.edImageInput.value = '';
                if (f) this.addImage(f);
            };

            // Clicar na barra flutuante não deve tirar o foco da caixa de texto
            ED.floatBar.addEventListener('mousedown', (e) => {
                if (!e.target.closest('select, input')) e.preventDefault();
            });
            ED.fbSizeUp.onclick = () => this.change(b => { b.size = Math.min(200, b.size + 2); });
            ED.fbSizeDown.onclick = () => this.change(b => { b.size = Math.max(6, b.size - 2); });
            ED.fbSpUp.onclick = () => this.change(b => { b.spacing = Math.min(30, Math.round((b.spacing + 0.5) * 10) / 10); });
            ED.fbSpDown.onclick = () => this.change(b => { b.spacing = Math.max(-2, Math.round((b.spacing - 0.5) * 10) / 10); });
            ED.fbBold.onclick = () => this.change(b => { b.bold = !b.bold; });
            ED.fbItalic.onclick = () => this.change(b => { b.italic = !b.italic; });
            ED.fbColor.addEventListener('input', () => this.change(b => { b.color = ED.fbColor.value; }));
            ED.fbFont.addEventListener('change', () => {
                this.change(b => { b.family = ED.fbFont.value; });
                this.focusActive();
            });
            ED.fbOpacity.addEventListener('input', () => this.change(b => { b.opacity = Number(ED.fbOpacity.value) / 100; }));
            ED.fbAllPages.onclick = () => this.change(b => { b.allPages = !b.allPages; });
            ED.fbDelete.onclick = () => { if (this.active) this.removeBox(this.active); };

            ED.edScroll.addEventListener('pointerdown', (e) => this.onBackgroundPointerDown(e));
            ED.edScroll.addEventListener('scroll', () => this.placeToolbar());
            window.addEventListener('resize', () => { if (this.isOpen) this.placeToolbar(); });
            ED.editor.addEventListener('keydown', (e) => this.onKeyDown(e));
        },

        async open(pageIndex = 0) {
            if (!S.view || this.isOpen || S.busy) return;
            this.isOpen = true;
            this.boxes.forEach(b => b.url && URL.revokeObjectURL(b.url));
            this.boxes = [];
            this.els.clear();
            this.active = null;
            ED.editor.hidden = false;
            document.body.style.overflow = 'hidden';
            await this.goToPage(pageIndex, true);
        },
        close() {
            this.isOpen = false;
            this.renderToken++;
            if (this.renderTask) { try { this.renderTask.cancel(); } catch (e) { /* ignora */ } this.renderTask = null; }
            this.boxes.forEach(b => b.url && URL.revokeObjectURL(b.url));
            this.boxes = [];
            this.els.clear();
            this.active = null;
            ED.edLayer.replaceChildren();
            ED.edCanvasHost.replaceChildren();
            ED.floatBar.hidden = true;
            ED.editor.hidden = true;
            document.body.style.overflow = '';
            DOM.grid.children[S.focus]?.focus({ preventScroll: true });
        },
        async cancel() {
            const pending = this.boxes.some(b => b.kind === 'image' || b.text.trim());
            if (pending) {
                const ok = await confirmMsg({ type: 'warn', title: 'Descartar alterações?', text: 'Os textos e imagens que ainda não foram aplicados ao PDF serão perdidos.', ok: 'Descartar' });
                if (!ok) return;
            }
            this.close();
        },

        // ---- página e zoom ----
        fitScale() {
            const avail = ED.edScroll.clientWidth - 64;
            return Math.round(Math.max(0.4, Math.min(2.5, avail / this.vp1.width)) * 100) / 100;
        },
        async goToPage(index, fit = false) {
            const total = S.sizes.length;
            if (index < 0 || index >= total) return;
            this.deactivate();
            this.page = index;
            const page = await S.view.getPage(index + 1);
            this.vp1 = page.getViewport({ scale: 1 });
            if (fit) this.scale = this.fitScale();
            this.layoutPage();
            this.rebuildBoxes();
            this.renderPage();
        },
        setZoom(value) {
            if (!this.vp1) return;
            this.scale = Math.round(Math.max(0.4, Math.min(4, value)) * 100) / 100;
            this.layoutPage();
            this.boxes.filter(b => this.els.has(b.id)).forEach(b => this.styleBox(b));
            this.renderPage();
            this.placeToolbar();
        },
        layoutPage() {
            ED.edPage.style.width = (this.vp1.width * this.scale) + 'px';
            ED.edPage.style.height = (this.vp1.height * this.scale) + 'px';
            ED.edZoomLabel.textContent = Math.round(this.scale * 100) + '%';
            const total = S.sizes.length;
            ED.edPageLabel.textContent = `Página ${this.page + 1} de ${total}`;
            ED.edPrev.disabled = this.page === 0;
            ED.edNext.disabled = this.page >= total - 1;
        },
        async renderPage() {
            const token = ++this.renderToken;
            const page = await S.view.getPage(this.page + 1);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const vp = page.getViewport({ scale: this.scale * dpr });
            const canvas = document.createElement('canvas');
            canvas.width = Math.floor(vp.width);
            canvas.height = Math.floor(vp.height);
            canvas.style.width = (vp.width / dpr) + 'px';
            canvas.style.height = (vp.height / dpr) + 'px';
            if (this.renderTask) { try { this.renderTask.cancel(); } catch (e) { /* ignora */ } }
            const task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp });
            this.renderTask = task;
            try { await task.promise; } catch (e) { return; }
            if (token !== this.renderToken || !this.isOpen) return;
            ED.edCanvasHost.replaceChildren(canvas);
        },

        // ---- caixas ----
        rebuildBoxes() {
            ED.edLayer.replaceChildren();
            this.els.clear();
            this.boxes.filter(b => b.page === this.page).forEach(b => this.createBoxEl(b));
        },
        visibleCenter() {
            const r = ED.edPage.getBoundingClientRect();
            const v = ED.edScroll.getBoundingClientRect();
            const cx = (Math.max(r.left, v.left) + Math.min(r.right, v.right)) / 2;
            const cy = (Math.max(r.top, v.top) + Math.min(r.bottom, v.bottom)) / 2;
            return { x: (cx - r.left) / this.scale, y: (cy - r.top) / this.scale };
        },
        addTextAtView() {
            this.deactivate();
            const c = this.visibleCenter();
            this.createTextBox(Math.max(20, c.x - 80), c.y);
        },
        createTextBox(x, y) {
            const d = this.defaults;
            const b = { id: this.nextId++, kind: 'text', page: this.page, text: '', x: 0, y: 0, allPages: false, ...d };
            b.x = Math.max(0, Math.min(x - this.PAD, this.vp1.width - 20));
            b.y = Math.max(0, Math.min(y - this.PAD - b.size * this.LH / 2, this.vp1.height - 20));
            this.boxes.push(b);
            this.createBoxEl(b);
            this.els.get(b.id).txt.focus();
            return b;
        },
        async addImage(file) {
            try {
                const data = await imageToEmbeddable(file);
                const ratio = data.height / data.width;
                const w = Math.min(this.vp1.width * 0.35, data.width * 0.75);
                const h = w * ratio;
                const c = this.visibleCenter();
                const b = {
                    id: this.nextId++, kind: 'image', page: this.page, allPages: false,
                    x: Math.max(0, Math.min(c.x - w / 2, this.vp1.width - w)),
                    y: Math.max(0, Math.min(c.y - h / 2, this.vp1.height - h)),
                    w, h, ratio, opacity: 1, data,
                    url: URL.createObjectURL(new Blob([data.bytes], { type: data.format === 'png' ? 'image/png' : 'image/jpeg' })),
                };
                this.boxes.push(b);
                this.createBoxEl(b);
                this.setActive(b);
                this.els.get(b.id).wrap.focus({ preventScroll: true });
            } catch (err) {
                alertMsg(friendly(err), 'error');
            }
        },
        createBoxEl(b) {
            const wrap = document.createElement('div');
            wrap.className = 'box' + (b.kind === 'image' ? ' box-image' : '');
            wrap.dataset.id = b.id;
            let txt = null;
            if (b.kind === 'text') {
                const grip = document.createElement('div');
                grip.className = 'box-grip';
                grip.title = 'Arraste para mover';
                grip.innerHTML = '<svg class="ic"><use href="#i-grip-vertical"/></svg>';
                txt = document.createElement('div');
                txt.className = 'box-text';
                txt.setAttribute('contenteditable', 'plaintext-only');
                if (txt.contentEditable !== 'plaintext-only') txt.setAttribute('contenteditable', 'true');
                txt.spellcheck = false;
                txt.dataset.placeholder = 'Digite aqui';
                txt.textContent = b.text;
                wrap.append(grip, txt);
                txt.addEventListener('focus', () => this.setActive(b));
                txt.addEventListener('input', () => {
                    b.text = txt.innerText.replace(/ /g, ' ').replace(/\n$/, '');
                    if (!txt.textContent.length || txt.innerHTML === '<br>') txt.innerHTML = '';
                    this.placeToolbar();
                });
                txt.addEventListener('paste', (e) => {
                    e.preventDefault();
                    const t = (e.clipboardData || window.clipboardData).getData('text/plain');
                    document.execCommand('insertText', false, t);
                });
                grip.addEventListener('pointerdown', (e) => { txt.focus(); this.startDrag(e, b, grip); });
            } else {
                wrap.tabIndex = 0;
                wrap.setAttribute('aria-label', 'Imagem: use Delete para excluir');
                const img = document.createElement('img');
                img.src = b.url;
                img.alt = '';
                img.draggable = false;
                const handle = document.createElement('div');
                handle.className = 'box-resize';
                handle.title = 'Arraste para redimensionar';
                wrap.append(img, handle);
                wrap.addEventListener('focus', () => this.setActive(b));
                wrap.addEventListener('pointerdown', (e) => {
                    if (e.target === handle) return;
                    wrap.focus({ preventScroll: true });
                    this.startDrag(e, b, wrap);
                });
                handle.addEventListener('pointerdown', (e) => {
                    wrap.focus({ preventScroll: true });
                    this.startResize(e, b, handle);
                });
            }
            ED.edLayer.appendChild(wrap);
            this.els.set(b.id, { wrap, txt });
            this.styleBox(b);
        },
        startDrag(e, b, target) {
            e.preventDefault();
            e.stopPropagation();
            target.setPointerCapture(e.pointerId);
            const sx = e.clientX, sy = e.clientY, ox = b.x, oy = b.y;
            const minVisible = 12;
            const move = (ev) => {
                const bw = b.kind === 'image' ? b.w : minVisible;
                b.x = Math.max(-bw + minVisible, Math.min(ox + (ev.clientX - sx) / this.scale, this.vp1.width - minVisible));
                b.y = Math.max(0, Math.min(oy + (ev.clientY - sy) / this.scale, this.vp1.height - minVisible));
                this.styleBox(b);
                this.placeToolbar();
            };
            const up = () => {
                target.removeEventListener('pointermove', move);
                target.removeEventListener('pointerup', up);
                target.removeEventListener('pointercancel', up);
            };
            target.addEventListener('pointermove', move);
            target.addEventListener('pointerup', up);
            target.addEventListener('pointercancel', up);
        },
        startResize(e, b, handle) {
            e.preventDefault();
            e.stopPropagation();
            handle.setPointerCapture(e.pointerId);
            const sx = e.clientX, ow = b.w;
            const move = (ev) => {
                b.w = Math.max(16, Math.min(ow + (ev.clientX - sx) / this.scale, this.vp1.width * 1.5));
                b.h = b.w * b.ratio;
                this.styleBox(b);
                this.placeToolbar();
            };
            const up = () => {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
        },
        styleBox(b) {
            const ref = b && this.els.get(b.id);
            if (!ref) return;
            const k = this.scale;
            ref.wrap.style.left = (b.x * k) + 'px';
            ref.wrap.style.top = (b.y * k) + 'px';
            ref.wrap.classList.toggle('all-pages', !!b.allPages);
            if (b.kind === 'image') {
                ref.wrap.style.width = (b.w * k) + 'px';
                ref.wrap.style.height = (b.h * k) + 'px';
                ref.wrap.style.opacity = b.opacity;
                return;
            }
            const t = ref.txt.style;
            t.padding = (this.PAD * k) + 'px';
            t.fontSize = (b.size * k) + 'px';
            t.letterSpacing = (b.spacing * k) + 'px';
            t.color = b.color;
            t.fontFamily = this.FONTS[b.family];
            t.fontWeight = b.bold ? '700' : '400';
            t.fontStyle = b.italic ? 'italic' : 'normal';
        },
        removeBox(b) {
            const ref = this.els.get(b.id);
            if (ref) ref.wrap.remove();
            this.els.delete(b.id);
            if (b.url) URL.revokeObjectURL(b.url);
            this.boxes = this.boxes.filter(x => x !== b);
            if (this.active === b) {
                this.active = null;
                ED.floatBar.hidden = true;
            }
        },
        isEmpty(b) { return b.kind === 'text' && !b.text.trim(); },
        setActive(b) {
            if (this.active === b) { this.syncToolbar(); this.placeToolbar(); return; }
            const prev = this.active;
            this.active = b;
            this.els.forEach((ref, id) => ref.wrap.classList.toggle('active', id === b.id));
            if (prev && this.isEmpty(prev)) this.removeBox(prev);
            this.syncToolbar();
            this.placeToolbar();
        },
        deactivate() {
            const prev = this.active;
            this.active = null;
            this.els.forEach(ref => ref.wrap.classList.remove('active'));
            ED.floatBar.hidden = true;
            if (prev && this.isEmpty(prev)) this.removeBox(prev);
            const ae = document.activeElement;
            if (ae && ED.edLayer.contains(ae)) ae.blur();
        },
        focusActive() {
            const ref = this.active && this.els.get(this.active.id);
            if (ref) (ref.txt || ref.wrap).focus({ preventScroll: true });
        },

        // ---- barra flutuante ----
        change(fn) {
            const b = this.active;
            if (!b) return;
            fn(b);
            if (b.kind === 'text') {
                this.defaults = { size: b.size, color: b.color, spacing: b.spacing, family: b.family, bold: b.bold, italic: b.italic };
            }
            this.styleBox(b);
            this.syncToolbar();
            this.placeToolbar();
        },
        syncToolbar() {
            const b = this.active;
            if (!b) return;
            ED.floatBar.classList.toggle('is-text', b.kind === 'text');
            ED.floatBar.classList.toggle('is-image', b.kind === 'image');
            ED.fbAllPages.classList.toggle('on', !!b.allPages);
            ED.fbAllPages.setAttribute('aria-pressed', !!b.allPages);
            if (b.kind === 'image') {
                ED.fbOpacity.value = Math.round(b.opacity * 100);
                return;
            }
            ED.fbColor.value = b.color;
            ED.fbSwatch.style.background = b.color;
            ED.fbSize.textContent = b.size;
            ED.fbSp.textContent = String(b.spacing);
            ED.fbFont.value = b.family;
            ED.fbBold.classList.toggle('on', b.bold);
            ED.fbItalic.classList.toggle('on', b.italic);
        },
        placeToolbar() {
            const b = this.active;
            const ref = b && this.els.get(b.id);
            if (!ref) { ED.floatBar.hidden = true; return; }
            const tb = ED.floatBar;
            tb.hidden = false;
            const r = ref.wrap.getBoundingClientRect();
            const top0 = ED.edBar.getBoundingClientRect().bottom + 6;
            const w = tb.offsetWidth, h = tb.offsetHeight;
            let top = r.top - h - 12;
            if (top < top0) top = r.bottom + 18;
            if (top + h > window.innerHeight - 4) top = Math.max(top0, window.innerHeight - h - 4);
            tb.style.top = top + 'px';
            tb.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
        },

        onBackgroundPointerDown(e) {
            if (e.button !== 0 || e.target.closest('.box')) return;
            if (this.active) {
                e.preventDefault();
                this.deactivate();
                return;
            }
            if (!e.target.closest('#edPage')) return;
            e.preventDefault();
            const rect = ED.edLayer.getBoundingClientRect();
            this.createTextBox((e.clientX - rect.left) / this.scale, (e.clientY - rect.top) / this.scale);
        },
        onKeyDown(e) {
            if (document.querySelector('dialog[open]')) return;
            const editingText = e.target.classList && e.target.classList.contains('box-text');
            if (e.key === 'Escape') {
                e.preventDefault();
                if (this.active) this.deactivate(); else this.cancel();
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.active && this.active.kind === 'image' && !editingText) {
                e.preventDefault();
                this.removeBox(this.active);
            } else if (e.key === 'PageDown' && !editingText) {
                e.preventDefault(); this.goToPage(this.page + 1);
            } else if (e.key === 'PageUp' && !editingText) {
                e.preventDefault(); this.goToPage(this.page - 1);
            }
        },

        // ---- gravação no PDF ----
        fontKey(family, bold, italic) {
            if (family === 'times') return 'TimesRoman' + (bold ? 'Bold' : '') + (italic ? 'Italic' : '');
            const base = family === 'courier' ? 'Courier' : 'Helvetica';
            return base + (bold && italic ? 'BoldOblique' : bold ? 'Bold' : italic ? 'Oblique' : '');
        },
        async apply() {
            this.deactivate();
            const items = this.boxes.filter(b => !this.isEmpty(b));
            if (!items.length) { this.close(); return; }
            const boxes = items.slice();
            this.close();
            run('Aplicando ao PDF...', async () => {
                const bad = new Set();
                const fonts = {};
                const vps = {};
                const touched = new Set();
                const viewport = async (i) => (vps[i] ||= await screenViewport(i));
                const all = range(0, S.sizes.length);
                for (const b of boxes) {
                    const pages = b.allPages ? all : [b.page];
                    if (b.kind === 'image') {
                        const img = await embedImage(S.doc, b.data);
                        for (const i of pages) {
                            const vp = await viewport(i);
                            const [px, py] = vp.convertToPdfPoint(b.x, b.y + b.h); // canto inferior esquerdo
                            S.doc.getPage(i).drawImage(img, { x: px, y: py, width: b.w, height: b.h, opacity: b.opacity, rotate: degrees(vp.rotation) });
                            touched.add(i);
                        }
                        continue;
                    }
                    const key = this.fontKey(b.family, b.bold, b.italic);
                    if (!fonts[key]) fonts[key] = await S.doc.embedFont(StandardFonts[key]);
                    const font = fonts[key];
                    const color = hexToRgb(b.color);
                    const lines = b.text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
                    for (const i of pages) {
                        const vp = await viewport(i);
                        const page = S.doc.getPage(i);
                        lines.forEach((raw, li) => {
                            if (!raw.trim()) return;
                            const line = sanitize(font, raw, bad);
                            const baseY = b.y + this.PAD + li * this.LH * b.size + this.BASELINE[b.family] * b.size;
                            let x = b.x + this.PAD;
                            if (!b.spacing) {
                                drawTextOnScreen(page, vp, line, { x, y: baseY, size: b.size, font, color });
                                return;
                            }
                            // pdf-lib não tem espaçamento entre letras: desenhamos letra por letra
                            for (const ch of Array.from(line)) {
                                if (ch !== ' ') drawTextOnScreen(page, vp, ch, { x, y: baseY, size: b.size, font, color });
                                x += font.widthOfTextAtSize(ch, b.size) + b.spacing;
                            }
                        });
                        touched.add(i);
                    }
                }
                await commit({ flash: [...touched], message: `Edição aplicada em ${plural(touched.size, 'página', 'páginas')}` });
                if (bad.size) {
                    await alertMsg(`Alguns caracteres não existem nas fontes padrão do PDF e foram trocados por "?": ${[...bad].join(' ')}`, 'warn');
                }
            });
        },
    };

    // ------------------------------------------------------------------
    // Eventos
    // ------------------------------------------------------------------
    function cardIndex(el) {
        const card = el.closest('.page-card');
        return card ? Number(card.dataset.index) : null;
    }

    function bindGrid() {
        const grid = DOM.grid;
        grid.addEventListener('click', (e) => {
            const i = cardIndex(e.target);
            if (i === null || S.busy) return;
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'view') return Viewer.open(i);
            if (act === 'rotate') return rotate([i], 90);
            if (act === 'edit') return Editor.open(i);
            if (act === 'delete') return removePages([i]);
            if (act === 'left') return movePage(i, i - 1);
            if (act === 'right') return movePage(i, i + 1);
            toggleSelect(i, e.shiftKey);
        });
        grid.addEventListener('dblclick', (e) => {
            const i = cardIndex(e.target);
            // Os dois cliques já alternaram a seleção duas vezes (estado original mantido)
            if (i !== null && !e.target.closest('[data-act]')) Editor.open(i);
        });
        grid.addEventListener('keydown', (e) => {
            const i = cardIndex(e.target);
            if (i === null) return;
            const cols = Math.max(1, Math.round(grid.clientWidth / (grid.children[0]?.offsetWidth + 22 || 1)));
            const map = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
            if (e.key in map) {
                e.preventDefault();
                if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) return movePage(i, i + map[e.key]);
                const next = i + map[e.key];
                focusCard(next);
                if (e.shiftKey) { S.anchor ??= i; toggleSelect(S.focus, true); }
            } else if (e.key === ' ') {
                e.preventDefault(); toggleSelect(i, e.shiftKey);
            } else if (e.key === 'Enter') {
                e.preventDefault(); Viewer.open(i);
            } else if (e.key === 'Home') {
                e.preventDefault(); focusCard(0);
            } else if (e.key === 'End') {
                e.preventDefault(); focusCard(S.sizes.length - 1);
            }
        });

        // Reordenar arrastando (mouse)
        grid.addEventListener('dragstart', (e) => {
            const i = cardIndex(e.target);
            if (i === null || S.busy) { e.preventDefault(); return; }
            S.dragFrom = i;
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(i));
            requestAnimationFrame(() => grid.children[i]?.classList.add('dragging'));
        });
        const clearMarks = () => grid.querySelectorAll('.drop-before, .drop-after').forEach(c => c.classList.remove('drop-before', 'drop-after'));
        grid.addEventListener('dragover', (e) => {
            if (S.dragFrom === null) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const card = e.target.closest('.page-card');
            if (!card) return;
            const r = card.getBoundingClientRect();
            const after = e.clientX > r.left + r.width / 2;
            clearMarks();
            card.classList.add(after ? 'drop-after' : 'drop-before');
        });
        grid.addEventListener('drop', (e) => {
            if (S.dragFrom === null) return;
            e.preventDefault();
            e.stopPropagation();
            const card = e.target.closest('.page-card');
            const from = S.dragFrom;
            if (card) {
                let to = Number(card.dataset.index) + (card.classList.contains('drop-after') ? 1 : 0);
                if (from < to) to--;
                clearMarks();
                movePage(from, to);
            }
        });
        grid.addEventListener('dragend', () => {
            S.dragFrom = null;
            clearMarks();
            grid.querySelectorAll('.dragging').forEach(c => c.classList.remove('dragging'));
        });
    }

    function bindFileDrop() {
        let depth = 0;
        const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
        window.addEventListener('dragenter', (e) => {
            if (!hasFiles(e) || Editor.isOpen) return;
            depth++;
            if (S.doc) DOM.dropOverlay.hidden = false; else DOM.dropZone.classList.add('over');
        });
        window.addEventListener('dragleave', (e) => {
            if (!hasFiles(e)) return;
            if (--depth <= 0) { depth = 0; DOM.dropOverlay.hidden = true; DOM.dropZone.classList.remove('over'); }
        });
        window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
        window.addEventListener('drop', (e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth = 0;
            DOM.dropOverlay.hidden = true;
            DOM.dropZone.classList.remove('over');
            if (!Editor.isOpen) addFiles(e.dataTransfer.files);
        });
    }

    function bindShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (Editor.isOpen || document.querySelector('dialog[open]') || !S.doc) {
                if (e.key === '?' && !Editor.isOpen && !document.querySelector('dialog[open]') && !isTyping(e)) openDialog($('helpDialog'));
                return;
            }
            if (isTyping(e)) return;
            const mod = e.ctrlKey || e.metaKey;
            const k = e.key.toLowerCase();
            if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
            else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
            else if (mod && k === 'a') { e.preventDefault(); setSelection(range(0, S.sizes.length)); }
            else if (mod && k === 's') { e.preventDefault(); download(); }
            else if (mod) return;
            else if (e.key === 'Escape') setSelection([]);
            else if (e.key === 'Delete' || e.key === 'Backspace') { if (S.selected.size) { e.preventDefault(); removePages(selectedList()); } }
            else if (k === 'r' && S.selected.size) rotate(selectedList(), e.shiftKey ? -90 : 90);
            else if (e.key === '?') openDialog($('helpDialog'));
        });
    }

    function isTyping(e) {
        const t = e.target;
        return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    }

    function bindUI() {
        $('pickFilesHero').onclick = pickFiles;
        $('addFilesButton').onclick = pickFiles;
        DOM.dropZone.addEventListener('click', (e) => { if (e.target === DOM.dropZone) pickFiles(); });
        DOM.fileInput.onchange = () => { const files = Array.from(DOM.fileInput.files); DOM.fileInput.value = ''; addFiles(files); };
        document.querySelectorAll('.feature').forEach(f => { f.addEventListener('click', pickFiles); });

        $('selectAllButton').onclick = () => setSelection(range(0, S.sizes.length));
        $('clearSelButton').onclick = () => setSelection([]);
        $('undoButton').onclick = undo;
        $('redoButton').onclick = redo;

        $('rotateLeftButton').onclick = () => rotate(selectedList(), -90);
        $('rotateRightButton').onclick = () => rotate(selectedList(), 90);
        $('duplicateButton').onclick = () => duplicate(selectedList());
        $('extractButton').onclick = () => extract(selectedList());
        $('replaceButton').onclick = () => replacePage(selectedList()[0]);
        $('blankButton').onclick = insertBlank;
        $('reverseButton').onclick = reverse;
        $('deleteButton').onclick = () => removePages(selectedList());

        $('textButton').onclick = () => Editor.open(S.selected.size ? selectedList()[0] : S.focus);
        $('stampButton').onclick = () => {
            Editor.open(S.selected.size ? selectedList()[0] : S.focus);
            ED.edImageInput.click(); // precisa ocorrer no mesmo clique do usuário
        };
        $('watermarkButton').onclick = watermarkFlow;
        $('numbersButton').onclick = numbersFlow;
        $('propsButton').onclick = propsFlow;
        $('closeDocButton').onclick = () => closeDocument();
        $('downloadButton').onclick = download;
        DOM.fileName.addEventListener('keydown', (e) => { if (e.key === 'Enter') download(); });

        $('helpButton').onclick = () => openDialog($('helpDialog'));
        $('themeToggle').onclick = () => {
            const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
            document.documentElement.dataset.theme = next;
            storage('pdf-pro-theme', next);
        };

        // Tamanho das miniaturas
        const savedThumb = Number(storage('pdf-pro-thumb'));
        if (savedThumb >= 110 && savedThumb <= 300) DOM.thumbSize.value = savedThumb;
        const applyThumb = () => DOM.grid.style.setProperty('--thumb', DOM.thumbSize.value + 'px');
        applyThumb();
        DOM.thumbSize.addEventListener('input', applyThumb);
        DOM.thumbSize.addEventListener('change', () => {
            storage('pdf-pro-thumb', DOM.thumbSize.value);
            // Redesenha em maior resolução as miniaturas que ficaram grandes demais
            DOM.grid.querySelectorAll('.thumb').forEach((t) => {
                if (t.dataset.w && t.clientWidth > Number(t.dataset.w) * 1.25) observer.observe(t);
            });
        });

        // Visualizador
        $('vwPrev').onclick = () => Viewer.open(Viewer.index - 1);
        $('vwNext').onclick = () => Viewer.open(Viewer.index + 1);
        $('vwClose').onclick = () => Viewer.close();
        $('viewerDialog').addEventListener('keydown', (e) => {
            if (e.key === 'ArrowRight' && Viewer.index < S.sizes.length - 1) Viewer.open(Viewer.index + 1);
            if (e.key === 'ArrowLeft' && Viewer.index > 0) Viewer.open(Viewer.index - 1);
        });
        $('viewerDialog').addEventListener('click', (e) => { if (e.target.id === 'vwBody') Viewer.close(); });
        $('viewerDialog').addEventListener('close', () => { $('vwBody').replaceChildren(); focusCard(Viewer.index); });

        window.addEventListener('beforeunload', (e) => {
            if (S.doc && S.dirty) { e.preventDefault(); e.returnValue = ''; }
        });

        $('appVersion').textContent = APP_VERSION;
        $('year').textContent = new Date().getFullYear();
    }

    function registerServiceWorker() {
        if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
        if (location.hostname === 'localhost' && new URLSearchParams(location.search).has('nosw')) return;
        navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker não registrado:', err));
    }

    // ------------------------------------------------------------------
    // Início
    // ------------------------------------------------------------------
    bindUI();
    bindGrid();
    bindFileDrop();
    bindShortcuts();
    Editor.init();
    updateUI();
    registerServiceWorker();

    // Quando instalado como aplicativo, permite abrir PDFs pelo "Abrir com..." do sistema
    if ('launchQueue' in window) {
        window.launchQueue.setConsumer(async (params) => {
            if (!params.files || !params.files.length) return;
            const files = await Promise.all(params.files.map(h => h.getFile()));
            addFiles(files);
        });
    }

    // Exposto apenas para testes automatizados e depuração no console.
    window.PDFPro = { version: APP_VERSION, state: S, addFiles, undo, redo };
})();
