import { Utils } from './utils.js';
import { icon } from './icons.js';
import { DashboardPage } from './dashboard.js';
import { ModulesPage } from './modules.js';
import { SettingsPage } from './settings.js';
import { AboutPage } from './about.js';

const NAV_ITEMS = [
    { id: 'dashboard', label: 'Home', icon: 'home' },
    { id: 'modules', label: 'Modules', icon: 'modules' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
    { id: 'about', label: 'About', icon: 'about' }
];

const PAGE_CLASSES = {
    dashboard: DashboardPage,
    modules: ModulesPage,
    settings: SettingsPage,
    about: AboutPage
};

const SHELL = `
    <div class="app-frame">
        <header class="app-header">
            <div class="app-heading">
                <span class="app-eyebrow" id="manager-eyebrow">metamodule</span>
                <h1 class="app-title">OverlayFsx</h1>
                <p class="app-status" id="island-status">Checking device status...</p>
            </div>
            <button class="refresh-btn icon-btn" id="global-refresh-btn" title="Refresh" aria-label="Refresh">${icon('refresh')}</button>
        </header>

        <main class="app-content" id="page-content"></main>

        <nav class="tab-bar" id="bottom-nav" aria-label="Pages">
            <div class="tab-rail" id="tab-rail">
                <span class="tab-indicator" id="tab-indicator" aria-hidden="true"></span>
            </div>
        </nav>
    </div>
`;

class FriendlyApp {
    constructor(sessionId) {
        this.utils = Utils;
        this.sessionId = sessionId;
        this.currentPage = null;
        this.isLoading = false;
        this.pages = { dashboard: null, modules: null, settings: null, about: null };
        this.init();
    }

    async init() {
        this.renderNav();
        this.bindRefresh();
        this.bindSwipe();
        window.addEventListener('resize', () => this.syncIndicator(false), { passive: true });
        await this.showPage('dashboard');
        setTimeout(() => this.updateStatus(), 120);
    }

    async updateStatus() {
        const status = document.getElementById('island-status');
        if (!status) return;
        try {
            const mounted = await this.utils.isImageMounted();
            const rooted = await this.utils.checkRoot();

            status.className = 'app-status';
            if (mounted) {
                status.classList.add('ok');
                status.textContent = 'Ready, image mounted';
            } else if (!rooted) {
                status.classList.add('bad');
                status.textContent = 'Root access unavailable';
            } else {
                status.classList.add('warn');
                status.textContent = 'Image not mounted yet';
            }
        } catch {
            status.className = 'app-status bad';
            status.textContent = 'Status check failed';
        }
    }

    bindRefresh() {
        const btn = document.getElementById('global-refresh-btn');
        if (!btn) return;
        btn.addEventListener('click', async () => {
            if (this.isLoading) return;
            btn.classList.add('is-refreshing');
            try {
                await this.refreshCurrentPage();
                await this.updateStatus();
                this.utils.showToast('Everything is up to date', 'success', 1600);
            } catch {
                this.utils.showToast('Refresh failed', 'error');
            } finally {
                btn.classList.remove('is-refreshing');
            }
        });
    }

    bindSwipe() {
        const content = document.getElementById('page-content');
        if (!content) return;
        let startX = 0;
        let startY = 0;
        let blocked = false;

        content.addEventListener('touchstart', event => {
            if (document.body.classList.contains('sheet-open')) return;
            startX = event.changedTouches[0].screenX;
            startY = event.changedTouches[0].screenY;
            blocked = false;
        }, { passive: true });

        content.addEventListener('touchmove', event => {
            if (blocked) return;
            const dx = Math.abs(event.changedTouches[0].screenX - startX);
            const dy = Math.abs(event.changedTouches[0].screenY - startY);
            if (dy > dx + 10) blocked = true;
        }, { passive: true });

        content.addEventListener('touchend', event => {
            if (document.body.classList.contains('sheet-open') || blocked) return;
            const dx = event.changedTouches[0].screenX - startX;
            const dy = event.changedTouches[0].screenY - startY;
            if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx) * 0.6) return;

            const order = NAV_ITEMS.map(item => item.id);
            const index = order.indexOf(this.currentPage);
            if (index === -1) return;
            let next = index;
            if (dx < 0 && index < order.length - 1) next = index + 1;
            else if (dx > 0 && index > 0) next = index - 1;
            if (next !== index) this.showPage(order[next]);
        }, { passive: true });
    }

    renderNav() {
        const rail = document.getElementById('tab-rail');
        const indicator = document.getElementById('tab-indicator');
        if (!rail) return;
        if (!rail.dataset.ready) {
            rail.querySelectorAll('.tab').forEach(tab => tab.remove());
            NAV_ITEMS.forEach(item => {
                const tab = document.createElement('button');
                tab.className = 'tab';
                tab.dataset.route = item.id;
                tab.setAttribute('aria-label', item.label);
                tab.innerHTML = `<span class="tab-icon">${icon(item.icon)}</span><span class="tab-label">${item.label}</span>`;
                tab.addEventListener('click', () => {
                    if (this.currentPage !== tab.dataset.route) this.showPage(tab.dataset.route);
                });
                rail.appendChild(tab);
            });
            rail.dataset.ready = '1';
        }
        rail.querySelectorAll('.tab').forEach(tab => {
            const active = tab.dataset.route === this.currentPage;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-current', active ? 'page' : 'false');
            if (active) {
                const left = tab.offsetLeft - (rail.clientWidth - tab.offsetWidth) / 2;
                rail.scrollTo({ left: Math.max(0, left), behavior: indicator?.dataset.ready ? 'smooth' : 'auto' });
            }
        });
        requestAnimationFrame(() => this.syncIndicator());
        if (indicator) indicator.setAttribute('data-ready', '1');
    }

    syncIndicator(animate = true) {
        const rail = document.getElementById('tab-rail');
        const indicator = document.getElementById('tab-indicator');
        const active = rail?.querySelector('.tab.active');
        if (!rail || !indicator || !active) return;
        const railRect = rail.getBoundingClientRect();
        const rect = active.getBoundingClientRect();
        const left = rect.left - railRect.left + rail.scrollLeft;
        const top = rect.top - railRect.top + rail.scrollTop;
        const shouldAnimate = animate && indicator.dataset.ready === '1';
        indicator.style.transition = shouldAnimate ? '' : 'none';
        indicator.style.width = `${rect.width}px`;
        indicator.style.height = `${rect.height}px`;
        indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
        indicator.dataset.ready = '1';
        if (!shouldAnimate) {
            indicator.offsetWidth;
            indicator.style.transition = '';
        }
    }

    decorate() {
        const content = document.getElementById('page-content');
        if (!content) return;
        content.querySelectorAll('.hero-card, .stat-tile, .section-card, .module-row, .path-row, .identity-row, .credit-row').forEach((element, index) => {
            element.style.setProperty('--i', String(index % 24));
        });
    }

    enterPage() {
        const content = document.getElementById('page-content');
        if (!content) return;
        content.classList.remove('is-entering');
        void content.offsetWidth;
        content.classList.add('is-entering');
    }

    async refreshCurrentPage() {
        const page = this.pages[this.currentPage];
        if (!page) return;
        if (typeof page.update === 'function') await page.update();
        else if (typeof page.render === 'function') {
            const content = document.getElementById('page-content');
            content.innerHTML = await page.render();
            if (typeof page.bindEvents === 'function') await page.bindEvents();
        }
        this.decorate();
        this.enterPage();
    }

    async showPage(route) {
        if (this.isLoading) return;
        this.isLoading = true;
        this.currentPage = route;
        this.renderNav();
        document.querySelector('.app-frame')?.scrollTo({ top: 0, left: 0, behavior: 'auto' });

        const content = document.getElementById('page-content');
        content.innerHTML = `
            <div class="page">
                <div class="section-card loading-card">
                    <span class="loading-note">Loading your device details...</span>
                </div>
            </div>
        `;

        try {
            const PageClass = PAGE_CLASSES[route];
            if (!PageClass) throw new Error('Unknown page');
            this.pages[route] = new PageClass(this);
            content.innerHTML = await this.pages[route].render();
            this.decorate();
            await this.pages[route].bindEvents();
            this.enterPage();
        } catch (error) {
            content.innerHTML = `
                <div class="page">
                    <div class="section-card">
                        <div class="section-title">Something went wrong</div>
                        <div class="section-body muted">${this.utils.escapeHTML(error.message)}</div>
                        <div class="button-row"><button class="primary-btn" id="retry-page">Try again</button></div>
                    </div>
                </div>
            `;
            document.getElementById('retry-page')?.addEventListener('click', () => this.showPage(route));
            this.enterPage();
        } finally {
            this.isLoading = false;
        }
    }
}

async function resolveLogFile() {
    const moduleDir = CONFIG.BINARY.substring(0, CONFIG.BINARY.lastIndexOf('/'));
    const command = `. "${moduleDir}/utils.sh" >/dev/null 2>&1; ofx_log_path`;
    try {
        const path = (await Utils.execCommand(command)).trim();
        if (Utils.validLogPath(path)) {
            CONFIG.LOG_FILE = path;
        } else {
            CONFIG.LOG_FILE = '';
        }
    } catch {
        CONFIG.LOG_FILE = '';
    }
}

async function updateManagerEyebrow() {
    const eyebrow = document.getElementById('manager-eyebrow');
    if (!eyebrow) return;
    try {
        const manager = await Utils.detectManager();
        if (manager.name === 'APatch' || manager.name === 'KernelSU') {
            eyebrow.textContent = `${manager.name} metamodule`;
        }
    } catch {}
}

export async function bootApp() {
    document.getElementById('app-shell').innerHTML = SHELL;
    await Promise.all([resolveLogFile(), updateManagerEyebrow()]);
    const sessionId = Date.now().toString(36);
    Utils.logToFile(`WebUI opened session=${sessionId}`, 'INFO');
    window.app = new FriendlyApp(sessionId);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootApp);
} else {
    bootApp();
}
