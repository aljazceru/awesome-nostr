'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `Expected function ${name} in script.js`);
    let depth = 0;
    let bodyStarted = false;
    for (let i = start; i < source.length; i += 1) {
        if (source[i] === '{') {
            depth += 1;
            bodyStarted = true;
        } else if (source[i] === '}') {
            depth -= 1;
            if (bodyStarted && depth === 0) {
                return source.slice(start, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function ${name}`);
}

class FakeElement {
    constructor(tagName, attrs = {}, text = '') {
        this.tagName = tagName.toUpperCase();
        this.attrs = { ...attrs };
        this.children = [];
        this.childNodes = [];
        this.className = attrs.class || '';
        this.innerHTML = '';
        this.src = attrs.src || '';
        this.href = attrs.href || '';
        this.target = '';
        this.rel = '';
        this._text = text;
    }

    get textContent() {
        if (this.childNodes.length > 0) {
            return this.childNodes
                .filter(node => !node._removed)
                .map(node => (
                    node.nodeType === 3 ? node.data : node.textContent
                )).join('');
        }
        return this._text;
    }

    set textContent(value) {
        this._text = String(value);
        this.childNodes = [];
        this.children = [];
    }

    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }

    setAttribute(name, value) {
        this.attrs[name] = String(value);
    }

    appendChild(node) {
        this.childNodes.push(node);
        if (node.tagName) {
            this.children.push(node);
        }
        return node;
    }

    remove() {
        this._removed = true;
    }

    cloneNode(deep) {
        const clone = new FakeElement(this.tagName, this.attrs, this._text);
        clone.className = this.className;
        if (deep) {
            this.childNodes.forEach(node => {
                if (node._removed) return;
                if (node.nodeType === 3) {
                    clone.appendChild({ nodeType: 3, data: node.data });
                } else {
                    clone.appendChild(node.cloneNode(true));
                }
            });
        }
        return clone;
    }

    querySelectorAll(selector) {
        const out = [];
        if (selector === ':scope > ul') {
            return this.children.filter(child => child.tagName === 'UL' && !child._removed);
        }
        const visit = (node) => {
            node.children.forEach(child => {
                if (child._removed) return;
                if (
                    (selector === 'a' && child.tagName === 'A') ||
                    (selector === 'ul' && child.tagName === 'UL') ||
                    (selector === 'img' && child.tagName === 'IMG')
                ) {
                    out.push(child);
                }
                visit(child);
            });
        };
        visit(this);
        return out;
    }

    querySelector(selector) {
        if (selector === 'img[alt="stars"]') {
            return this.querySelectorAll('img').find(img => img.getAttribute('alt') === 'stars') || null;
        }
        if (selector === '.resource-content') {
            return this._contentEl || null;
        }
        return null;
    }

    get outerHTML() {
        return `<${this.tagName.toLowerCase()} src="${this.src}"></${this.tagName.toLowerCase()}>`;
    }
}

function loadHelpers() {
    const source = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    const context = {
        URL,
        console: { warn() {} },
        lnAddressFromChip(href, label) {
            if (href.startsWith('lightning:') && label.toLowerCase().includes('zap')) {
                return href.slice('lightning:'.length);
            }
            return null;
        },
        document: {
            createElement(tag) {
                const el = new FakeElement(tag);
                if (tag === 'div') {
                    el._contentEl = new FakeElement('div', { class: 'resource-content' });
                }
                return el;
            },
            createTextNode(data) {
                return { nodeType: 3, data: String(data) };
            }
        }
    };
    const snippet = [
        extractFunction(source, 'parseListItem'),
        extractFunction(source, 'createResourceCard')
    ].join('\n');
    vm.runInNewContext(snippet, context);
    return context;
}

test('parseListItem keeps nested sub-bullets in children without polluting parent metadata', () => {
    const { parseListItem } = loadHelpers();
    const li = new FakeElement('li');
    li.appendChild(new FakeElement('a', { href: 'https://sidecar.top' }, 'Sidecar'));
    li.appendChild(new FakeElement('img', {
        alt: 'stars',
        src: 'https://img.shields.io/github/stars/dmnyc/sidecar.svg?style=social'
    }));
    li.appendChild({ nodeType: 3, data: ' - Multi-account NIP-07 signer.' });

    const nested = new FakeElement('ul');
    const childA = new FakeElement('li');
    childA.appendChild(new FakeElement('a', { href: 'https://chromewebstore.google.com/detail/a' }, 'Chrome Web Store'));
    childA.appendChild({ nodeType: 3, data: ' - Browser extension' });
    const childB = new FakeElement('li');
    childB.appendChild(new FakeElement('a', { href: 'https://addons.mozilla.org/en-US/firefox/addon/b' }, 'Firefox Add-ons'));
    nested.appendChild(childA);
    nested.appendChild(childB);
    li.appendChild(nested);

    const parsed = parseListItem(li);
    assert.equal(parsed.name, 'Sidecar');
    assert.equal(parsed.link, 'https://sidecar.top');
    assert.equal(parsed.description, 'Multi-account NIP-07 signer.');
    assert.equal(parsed.lnAddress, null);
    assert.equal(parsed.children.length, 2);
    assert.equal(parsed.children[0].name, 'Chrome Web Store');
    assert.equal(parsed.children[0].link, 'https://chromewebstore.google.com/detail/a');
    assert.equal(parsed.children[0].description, 'Browser extension');
    assert.equal(parsed.children[1].name, 'Firefox Add-ons');
    assert.equal(parsed.children[1].description, '');
});

test('parseListItem does not leak nested chip or star badge onto parent', () => {
    const { parseListItem } = loadHelpers();
    const li = new FakeElement('li');
    li.appendChild(new FakeElement('a', { href: 'https://example.org' }, 'Parent'));
    li.appendChild({ nodeType: 3, data: ' - Parent item.' });

    const nested = new FakeElement('ul');
    const child = new FakeElement('li');
    child.appendChild(new FakeElement('a', { href: 'https://example.org/child' }, 'Child'));
    child.appendChild(new FakeElement('img', {
        alt: 'stars',
        src: 'https://img.shields.io/github/stars/example/child.svg'
    }));
    child.appendChild(new FakeElement('a', { href: 'lightning:alice@example.org' }, '⚡ zap'));
    nested.appendChild(child);
    li.appendChild(nested);

    const parsed = parseListItem(li);
    assert.equal(parsed.lnAddress, null);
    assert.equal(parsed.stars, 0);
    assert.equal(parsed.children.length, 1);
    assert.equal(parsed.children[0].lnAddress, 'alice@example.org');
});

test('createResourceCard appends resource-subitems only when children exist and skips unsafe links', () => {
    const { createResourceCard } = loadHelpers();

    const plainCard = createResourceCard({
        name: 'Plain',
        link: 'https://example.org',
        description: 'No subitems.',
        stars: 0,
        lnAddress: null,
        donateUrl: null,
        children: []
    });
    assert.equal(plainCard._contentEl.children.length, 0);

    const card = createResourceCard({
        name: 'Sidecar',
        link: 'https://sidecar.top',
        description: 'NIP-07 signer.',
        stars: 0,
        lnAddress: null,
        donateUrl: null,
        children: [
            { name: 'Chrome Web Store', link: 'https://chromewebstore.google.com/detail/a', description: 'Install' },
            { name: 'Unsafe', link: 'javascript:alert(1)', description: 'Text only' }
        ]
    });
    assert.equal(card._contentEl.children.length, 1);
    const subList = card._contentEl.children[0];
    assert.equal(subList.className, 'resource-subitems');
    assert.equal(subList.children.length, 2);

    const firstAnchor = subList.children[0].children[0];
    assert.equal(firstAnchor.tagName, 'A');
    assert.equal(firstAnchor.href, 'https://chromewebstore.google.com/detail/a');
    assert.equal(firstAnchor.target, '_blank');
    assert.equal(firstAnchor.textContent, 'Chrome Web Store');
    assert.equal(subList.children[0].textContent, 'Chrome Web Store - Install');

    assert.equal(subList.children[1].children[0].tagName, 'SPAN');
    assert.equal(subList.children[1].textContent, 'Unsafe - Text only');
});
