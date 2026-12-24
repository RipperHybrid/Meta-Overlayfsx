import { icon } from './icons.js';

export class AboutPage {
    constructor(app) {
        this.app = app;
        this.info = this.emptyInfo();
        this.maintainer = {
            name: 'AshBorn',
            role: 'Fork maintainer, WebUI and core',
            handle: '@RipperHybrid',
            avatar: 'https://github.com/RipperHybrid.png?size=96',
            link: 'https://github.com/RipperHybrid'
        };
        this.credits = [
            { name: 'weishu / tiann', role: 'KernelSU creator and core', handle: '@tiann', avatar: 'https://github.com/tiann.png?size=96', link: 'https://github.com/tiann' },
            { name: 'Ylarod', role: 'Magic Mount', handle: '@Ylarod', avatar: 'https://github.com/Ylarod.png?size=96', link: 'https://github.com/Ylarod' },
            { name: 'Wang Han', role: 'GitHub: @aviraxp', handle: '@aviraxp', avatar: 'https://github.com/aviraxp.png?size=96', link: 'https://github.com/aviraxp' },
            { name: '7a72', role: 'GitHub: @7a72', handle: '@7a72', avatar: 'https://github.com/7a72.png?size=96', link: 'https://github.com/7a72' }
        ];
    }

    async render() {
        this.info = await this.readInfo();
        this.managerName = (await this.app.utils.detectManager()).name;
        return this.buildHTML();
    }

    emptyInfo() {
        return {
            id: '-', moduleDir: '-', name: '-', version: '-', versionCode: '-',
            author: '-', metamodule: '0', enabled: 'false'
        };
    }

    async readInfo() {
        const direct = this.app.utils.getModuleInfo();
        if (direct) return direct;

        try {
            const moduleDir = CONFIG.BINARY.substring(0, CONFIG.BINARY.lastIndexOf('/'));
            const raw = await this.app.utils.execCommand(
                `cat "${moduleDir}/module.prop"; echo "|||"; if [ -e "${moduleDir}/disable" ] || [ -e "${moduleDir}/remove" ]; then echo false; else echo true; fi`
            );
            const split = raw.indexOf('|||');
            if (split === -1) return this.emptyInfo();
            const prop = {};
            raw.substring(0, split).split('\n').forEach(line => {
                const index = line.indexOf('=');
                if (index <= 0) return;
                prop[line.substring(0, index).trim()] = line.substring(index + 1).trim();
            });
            return {
                id: prop.id || '-',
                moduleDir,
                name: prop.name || '-',
                version: prop.version || '-',
                versionCode: prop.versionCode || '-',
                author: prop.author || '-',
                metamodule: prop.metamodule || '0',
                enabled: raw.substring(split + 3).trim() === 'true' ? 'true' : 'false'
            };
        } catch (error) {
            return this.emptyInfo();
        }
    }

    kv(key, value, cls = '') {
        return `
            <div class="identity-row">
                <span>${this.app.utils.escapeHTML(key)}</span>
                <b class="${cls}">${this.app.utils.escapeHTML(value)}</b>
            </div>
        `;
    }

    person(entry) {
        const esc = this.app.utils.escapeHTML;
        const mark = (entry.name || '?').trim().charAt(0).toUpperCase() || '?';
        const link = entry.link || (entry.handle?.startsWith('@') ? `https://github.com/${entry.handle.slice(1)}` : '');
        const avatar = entry.avatar
            ? `<img class="credit-avatar" src="${esc(entry.avatar)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fallback="${esc(mark)}">`
            : `<span class="credit-mark">${esc(mark)}</span>`;
        const action = link
            ? `<button class="path-copy credit-link" data-link="${esc(link)}" aria-label="Open GitHub profile">${icon('external')}</button>`
            : '';
        return `
            <div class="credit-row">
                ${avatar}
                <span class="credit-copy">
                    <b>${esc(entry.name)}</b>
                    <span>${esc(entry.role)}</span>
                    ${entry.handle ? `<small>${esc(entry.handle)}</small>` : ''}
                </span>
                ${action}
            </div>
        `;
    }

    buildHTML() {
        const info = this.info;
        const enabled = info.enabled === 'true';

        return `
        <div class="page">
            <section class="section-card intro-card">
                <div class="section-title">What is OverlayFsx?</div>
                <div class="section-body">OverlayFsx is a metamodule that moves module payloads into a 2 GB sparse ext4 image and overlays them at boot. There is no daemon, and the WebUI shows live mounts and file conflicts from the kernel.</div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Module details</div>
                        <div class="section-note">${this.managerName ? `Information reported by ${this.app.utils.escapeHTML(this.managerName)}` : 'Information reported by your root manager'}</div>
                    </div>
                </div>
                <div class="section-body identity-list">
                    ${this.kv('Name', info.name || '-')}
                    ${this.kv('Version', info.version || '-')}
                    ${this.kv('Version code', info.versionCode || '-')}
                    ${this.kv('Author', info.author || '-')}
                    ${this.kv('Module ID', info.id || '-')}
                    ${this.kv('Type', info.metamodule === '1' ? 'Meta module' : 'Regular module')}
                    ${this.kv('Status', enabled ? 'Enabled' : 'Disabled', enabled ? 'ok' : 'bad')}
                </div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Maintainer</div>
                        <div class="section-note">This fork is maintained separately</div>
                    </div>
                </div>
                <div class="section-body">
                    ${this.person(this.maintainer)}
                    <div class="soft-note">Report fork issues to the maintainer. Do not report modified fork bugs to the original creators.</div>
                </div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Original base project</div>
                        <div class="section-note">Credits for the original work</div>
                    </div>
                </div>
                <div class="section-body">
                    <div class="soft-note">This fork is built on the original KernelSU Meta OverlayFS project and its module mounting work.</div>
                    ${this.credits.map(entry => this.person(entry)).join('')}
                </div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Paths</div>
                        <div class="section-note">Useful locations on your device</div>
                    </div>
                </div>
                ${this.app.utils.pathLine('Image: ', CONFIG.IMG_FILE)}
                ${this.app.utils.pathLine('Mount: ', CONFIG.MNT_DIR)}
                ${this.app.utils.pathLine('Modules: ', CONFIG.MODULES_DIR)}
                ${this.app.utils.pathLine('Binary: ', CONFIG.BINARY)}
            </section>
        </div>
        `;
    }

    openLink(url) {
        const target = String(url || '');
        if (!/^https?:\/\//.test(target)) return;
        const safe = target.replace(/[^a-zA-Z0-9:\/._?=&%#@+-]/g, '');
        this.app.utils.execCommand(`am start -a android.intent.action.VIEW -d '${safe}' 2>/dev/null || true`).catch(() => {
            try { window.open(target, '_blank', 'noopener,noreferrer'); } catch (error) {}
        });
    }

    async bindEvents() {
        this.app.utils.bindCopyButtons();
        document.querySelectorAll('.credit-link[data-link]').forEach(btn => {
            btn.addEventListener('click', () => this.openLink(btn.dataset.link));
        });
        document.querySelectorAll('.credit-avatar[data-fallback]').forEach(img => {
            img.addEventListener('error', () => {
                const mark = document.createElement('span');
                mark.className = 'credit-mark';
                mark.textContent = img.dataset.fallback || '?';
                img.replaceWith(mark);
            }, { once: true });
        });
    }
}
