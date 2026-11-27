// Что можно отдавать посетителям публичных страниц (ссылка, выставка):
// - toPublicWork — только поля, которые реально показываются, и без тех,
//   что владелец скрыл в настройках (цена, локация и т.д.); внутренние id
//   владельца/редактора и справочников наружу не уходят;
// - sanitizeHtml — описание из редактора без скриптов и опасных атрибутов.

const PUBLIC_WORK_FIELDS = [
    'id', 'name', 'year', 'technique', 'size', 'description',
    'artist_name', 'media_name', 'seria_name', 'status_name', 'status_color', 'location_name',
    'price', 'currency', 'edition',
];

// поле работы -> ключ visibleFields, которым его можно скрыть
const HIDEABLE = {
    price: 'price',
    location_name: 'location',
    technique: 'technique',
    year: 'year',
    seria_name: 'seria',
    media_name: 'media',
};

const publicFile = (f) => (f ? { id: f.id, ext: f.ext, name: f.name, url: f.url, thumb_url: f.thumb_url } : null);

export function toPublicWork(work, visibleFields) {
    const out = {};
    for (const key of PUBLIC_WORK_FIELDS) out[key] = work[key] ?? null;
    for (const [field, flag] of Object.entries(HIDEABLE)) {
        if (visibleFields && visibleFields[flag] === false) out[field] = null;
    }
    out.avatar = publicFile(work.avatar);
    out.images = (work.images || []).map(publicFile).filter(Boolean);
    return out;
}

// === Очистка HTML (белый список) ===
const ALLOWED_TAGS = new Set([
    'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sub', 'sup',
    'ol', 'ul', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'pre', 'code', 'span', 'div',
]);
const VOID_TAGS = new Set(['br']);
// содержимое этих тегов выбрасывается целиком
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi;
const SAFE_STYLE = /^(\s*(color|background-color|text-align)\s*:\s*[#\w(),.%\s-]+;?)+\s*$/i;
const SAFE_URL = /^(https?:|mailto:|tel:|\/|#)/i;

const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decodeEntities = (v) => String(v)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '\t').replace(/&newline;/gi, '\n');

function cleanAttrs(tag, rawAttrs) {
    const kept = [];
    const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
    let m;
    while ((m = re.exec(rawAttrs))) {
        const name = m[1].toLowerCase();
        let value = m[2] ?? '';
        if (value[0] === '"' || value[0] === "'") value = value.slice(1, -1);

        if (name === 'href' && tag === 'a') {
            // eslint-disable-next-line no-control-regex -- вырезаем управляющие символы из href
            const url = decodeEntities(value).replace(/[\s\u0000-\u001f]/g, '');
            if (SAFE_URL.test(url)) kept.push(`href="${escapeAttr(value)}"`);
        } else if (name === 'target' && tag === 'a') {
            kept.push('target="_blank"', 'rel="noopener noreferrer"');
        } else if (name === 'class') {
            const cls = value.split(/\s+/).filter(c => /^ql-[\w-]+$/.test(c));
            if (cls.length) kept.push(`class="${cls.join(' ')}"`);
        } else if (name === 'style') {
            if (SAFE_STYLE.test(value)) kept.push(`style="${escapeAttr(value)}"`);
        } else if (name === 'data-list' && tag === 'li') {
            if (/^[a-z]+$/.test(value)) kept.push(`data-list="${value}"`);
        }
    }
    return kept.length ? ' ' + [...new Set(kept)].join(' ') : '';
}

export function sanitizeHtml(html) {
    if (!html) return html;
    const src = String(html).replace(/<!--[\s\S]*?-->/g, '').replace(DROP_WITH_CONTENT, '');
    // теги пересобираем из разрешённого, всё остальное — текст (с экранированием < >)
    return src.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|[<>]/g, (whole, slash, name, attrs) => {
        if (!name) return whole === '<' ? '&lt;' : '&gt;';
        const tag = name.toLowerCase();
        if (!ALLOWED_TAGS.has(tag)) return '';
        if (slash) return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
        return `<${tag}${cleanAttrs(tag, attrs || '')}>`;
    });
}

// JSON для вставки внутрь <script type="application/json"> — «</script>» в
// названии работы не должен закрывать тег
export function jsonForScript(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
