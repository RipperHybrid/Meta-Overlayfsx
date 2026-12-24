import { icon } from './icons.js';

const CORE_MODULE_ID = 'meta-overlayfsx';

export class SettingsPage {
    constructor(app) {
        this.app = app;
        this.info = {
            imageSize: '-',
            imageUsage: '-',
            diskUsage: '-',
            status: { mounted: false, exists: false },
            moduleId: CORE_MODULE_ID,
            removePending: false,
            optimizeScheduled: false
        };
        this.mountResult = null;
        this.logFiles = [];
        this.selectedLogFile = null;
        this.policy = { disabled_modules: [], order_mode: 'auto', module_priorities: {} };
        this.moduleIds = [];
        this.moduleNames = {};
    }

    async render() {
        await this.loadData();
        return this.buildHTML();
    }

    buildHTML() {
        const esc = this.app.utils.escapeHTML;
        const { status, imageSize, imageUsage, diskUsage, removePending, optimizeScheduled } = this.info;
        const state = status.mounted
            ? { cls: 'ok', text: 'Image mounted' }
            : (status.exists ? { cls: 'warn', text: 'Image not mounted' } : { cls: 'bad', text: 'Image missing' });
        const mount = this.mountResult || {};
        const plan = mount.plan || {};
        const skipped = (plan.skipped || []).length;
        const plannedConflicts = Object.values(plan.partitions || {}).reduce((count, part) => count + ((part.conflicts || []).length), 0);
        const verified = Object.values(mount.partitions || []).filter(part => part?.verification && (part.verification.mount_present || (part.verification.errors || []).length)).length;
        const verifyErrors = Object.values(mount.partitions || {}).reduce((count, part) => count + ((part?.verification?.errors || []).length), 0);
        const preflight = mount.status
            ? `${mount.status.toUpperCase()}${mount.status === 'error' ? '' : (verifyErrors ? `, ${verifyErrors} verify issue${verifyErrors === 1 ? '' : 's'}` : '')}`
            : 'No result yet';
        const disabledModules = (this.policy.disabled_modules || []).filter(name => this.app.utils.validModuleId(name));
        const modulePreview = disabledModules.length
            ? disabledModules.slice(0, 3).map(name => esc(name)).join(', ') + (disabledModules.length > 3 ? ` +${disabledModules.length - 3}` : '')
            : 'None selected';
        const orderMode = this.policy.order_mode === 'manual' ? 'Manual' : 'Auto';

        return `
        <div class="page">
            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Storage</div>
                        <div class="section-note">Where module payloads live</div>
                    </div>
                    <span class="status-pill ${state.cls}">${state.text}</span>
                </div>
                <div class="settings-row"><span>Image size</span><b>${esc(imageSize)}</b></div>
                <div class="settings-row"><span>Used space</span><b>${esc(imageUsage)}</b></div>
                <div class="settings-row"><span>On-disk size</span><b>${esc(diskUsage)}</b></div>
                <div class="settings-row"><span>Preflight</span><b>${esc(preflight)}</b></div>
                ${plannedConflicts ? `<div class="settings-row"><span>Planned conflicts</span><b>${plannedConflicts}</b></div>` : ''}
                ${skipped ? `<div class="settings-row"><span>Skipped modules</span><b>${skipped}</b></div>` : ''}
                ${verified ? `<div class="settings-row"><span>Verified partitions</span><b>${verified}</b></div>` : ''}
                ${status.mounted ? `
                <div class="button-row">
                    <button class="warn-btn" id="optimize-image"${optimizeScheduled ? ' disabled' : ''}>${optimizeScheduled ? 'Compaction scheduled' : 'Compact storage'}</button>
                </div>
                <div class="soft-note">${optimizeScheduled
                    ? 'Storage compaction is already scheduled for the next boot. Reboot to apply it.'
                    : 'Compacting clears empty space in the image. A reboot is needed after it finishes.'}</div>
                ` : ''}
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Logs</div>
                        <div class="section-note">View what happened at boot</div>
                    </div>
                </div>
                ${this.app.utils.pathLine('Log folder: ', `${CONFIG.LOG_DIR}/logs`)}
                <div class="button-row">
                    <button class="primary-btn" id="view-logs">View logs</button>
                </div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Policy</div>
                        <div class="section-note">Skip modules on next boot</div>
                    </div>
                    <button class="small-btn" id="export-policy">Copy JSON</button>
                </div>

                <button class="policy-picker" id="edit-policy-modules">
                    <div class="policy-picker-main">
                        <span class="policy-picker-label">Modules</span>
                        <span class="policy-picker-value">${modulePreview}</span>
                    </div>
                    <div class="policy-picker-side">
                        <span class="policy-picker-state ${disabledModules.length ? 'active' : ''}">${disabledModules.length ? 'Active' : 'Inactive'}</span>
                        ${disabledModules.length ? `<span class="policy-picker-count">${disabledModules.length}</span>` : ''}
                    </div>
                </button>

                <button class="policy-picker" id="edit-policy-order">
                    <div class="policy-picker-main">
                        <span class="policy-picker-label">Mount order</span>
                        <span class="policy-picker-value">${orderMode === 'Manual' ? 'Manual priority' : 'Auto by module name'}</span>
                    </div>
                    <div class="policy-picker-side">
                        <span class="policy-picker-state ${orderMode === 'Manual' ? 'active' : ''}">${orderMode}</span>
                    </div>
                </button>

                <div class="soft-note">Changes are saved to policy.json and apply on the next boot.</div>
            </section>



            <section class="section-card ${removePending ? 'pending' : 'danger-zone'}">
                <div class="section-head">
                    <div>
                        <div class="section-title">${removePending ? 'Restore core module' : 'Danger zone'}</div>
                        <div class="section-note">${removePending
                            ? 'Core removal is queued for the next reboot.'
                            : 'Uninstalling affects the whole overlay system.'}</div>
                    </div>
                </div>
                <div class="button-row">
                    <button class="${removePending ? 'primary-btn' : 'danger-btn'}" id="uninstall-meta-btn">
                        ${removePending ? 'Restore core module' : 'Uninstall core module'}
                    </button>
                </div>
            </section>
        </div>
        `;
    }

    async getModuleId() {
        return this.app.utils.getCoreModuleId();
    }

    async moduleExists(id) {
        if (!this.app.utils.validModuleId(id)) return false;
        try {
            const check = `[ -d "${CONFIG.MODULES_DIR}/${id}" ] || [ -d "${CONFIG.MNT_DIR}/${id}" ]`;
            const out = await this.app.utils.execCommand(`${check} 2>/dev/null && echo "1"`);
            return out.trim() === '1';
        } catch (error) {
            return false;
        }
    }

    async loadData() {
        try {
            const utils = this.app.utils;
            const usage = await utils.getStorageUsage(CONFIG.IMG_FILE, CONFIG.MNT_DIR);
            const moduleId = await this.getModuleId();
            const target = `${CONFIG.MODULES_DIR}/${moduleId}/remove`;
            const [removePending, pending] = await Promise.all([
                utils.execCommand(`[ -f "${target}" ] && echo "1"`).then(() => true).catch(() => false),
                utils.getPendingFlags(moduleId)
            ]);
            this.mountResult = await utils.readMountResult();
            this.policy = await this.loadPolicy();
            const modules = await utils.listModules().catch(() => []);
            this.moduleIds = modules.map(item => item.id).sort((a, b) => this.compareModuleIds(a, b));
            this.moduleNames = Object.fromEntries(modules.map(item => [item.id, item.name]));

            this.info = {
                imageSize: usage.totalFormatted,
                imageUsage: `${usage.usedFormatted} of ${usage.totalFormatted} (${usage.percent}%)`,
                diskUsage: usage.diskUsedFormatted,
                status: { mounted: usage.mounted, exists: usage.exists },
                moduleId,
                removePending,
                optimizeScheduled: pending.optimizeScheduled
            };
        } catch (error) {
            this.mountResult = null;
            this.policy = { disabled_modules: [], order_mode: 'auto', module_priorities: {} };
            this.moduleIds = [];
            this.info = {
                imageSize: 'Error', imageUsage: 'Error', diskUsage: 'Error',
                status: { mounted: false, exists: false }, moduleId: CORE_MODULE_ID, removePending: false, optimizeScheduled: false
            };
        }
    }

    formatLogs(raw) {
        const esc = this.app.utils.escapeHTML;
        if (!raw || raw === 'No logs available') {
            return '<div class="log-summary"><span class="log-count">0 entries</span></div><div class="log-empty">No log entries yet.</div>';
        }

        const lines = raw.split('\n').filter(line => line.trim());
        const counts = { info: 0, warn: 0, bad: 0, verify: 0 };
        const rows = lines.map(line => {
            const parsed = this.parseLogLine(line);
            const text = parsed.text || '';
            const isVerifyIssue = /^Verify(?:\s|\/)/.test(text) && (parsed.level === 'WARN' || parsed.level === 'ERROR' || /missing|failed|unavailable/i.test(text));
            const levelCls = parsed.level === 'ERROR' ? 'bad' : parsed.level === 'WARN' ? 'warn' : 'info';
            const cls = [levelCls, isVerifyIssue ? 'verify-fail' : ''].filter(Boolean).join(' ');
            counts[levelCls] += 1;
            if (isVerifyIssue) counts.verify += 1;
            const meta = [];
            if (parsed.time) meta.push(`<span class="log-time">${esc(parsed.time)}</span>`);
            if (parsed.level) meta.push(`<span class="log-level">${esc(parsed.level)}</span>`);
            if (parsed.target) meta.push(`<span class="log-target">${esc(parsed.target)}</span>`);
            if (isVerifyIssue) meta.push(`<span class="log-tag verify">verify</span>`);
            return `<div class="log-line ${cls}"><div class="log-meta">${meta.join('<span class="log-dot"></span>')}</div><div class="log-text">${esc(parsed.text)}</div></div>`;
        }).join('');

        return `
            <div class="log-summary">
                <span class="log-count">${lines.length} entries</span>
                <span class="log-count info">${counts.info} info</span>
                <span class="log-count warn">${counts.warn} warnings</span>
                <span class="log-count bad">${counts.bad} errors</span>
                <span class="log-count bad">${counts.verify} verify issues</span>
            </div>
            <div class="log-lines">${rows}</div>
        `;
    }

    parseLogLine(line) {
        const logger = line.match(/^\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+(INFO|WARN|ERROR|DEBUG|TRACE)\s+([^\]]+)\]\s*(.*)$/);
        if (logger) {
            const clock = logger[1].match(/\d{2}:\d{2}:\d{2}/);
            return { time: clock ? clock[0] : '', level: logger[2], target: logger[3], text: logger[4] };
        }
        const script = line.match(/^\[(INFO|WARN|ERROR)\s+([^\]]+)\]\s*(.*)$/);
        if (script) {
            return { time: '', level: script[1], target: script[2], text: script[3] };
        }
        return { time: '', level: 'INFO', target: 'webui', text: line.replace(/^-\s*/, '') };
    }

    async bindEvents() {
        document.getElementById('view-logs')?.addEventListener('click', () => this.viewLogs());
        document.getElementById('optimize-image')?.addEventListener('click', event => this.optimize(event.currentTarget));
        document.getElementById('export-policy')?.addEventListener('click', () => this.exportPolicy());
        document.getElementById('edit-policy-modules')?.addEventListener('click', () => this.openModulePolicy());
        document.getElementById('edit-policy-order')?.addEventListener('click', () => this.openOrderPolicy());
        document.getElementById('uninstall-meta-btn')?.addEventListener('click', () => this.toggleCoreRemoval());

        this.app.utils.bindCopyButtons();
    }

    policyPath() {
        return `${CONFIG.LOG_DIR}/policy.json`;
    }

    logPolicyEntry(action, kind, value, level = 'INFO') {
        const text = String(value || '').replace(/[\r\n]+/g, ' ').slice(0, 160);
        this.app.utils.logToFile(`Policy ${action} ${kind}="${text}"`, level);
    }

    async loadPolicy() {
        let raw = '';
        let source = 'file';
        try {
            ({ raw, source } = await this.app.utils.readPolicyRaw());
            if (!raw || !raw.trim()) {
                const emptyKey = 'empty';
                if (this.app.lastPolicyLog !== emptyKey) {
                    this.app.lastPolicyLog = emptyKey;
                    this.logPolicyEntry('loaded empty', 'policy', `session=${this.app.sessionId} source=${source}`, 'INFO');
                }
                return this.app.utils.emptyPolicy();
            }
            const parsed = JSON.parse(raw);
            const hasLegacy = !!(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.prototype.hasOwnProperty.call(parsed, 'disabled_partitions'));
            const policy = this.app.utils.normalizePolicy(parsed);
            if (hasLegacy) {
                try {
                    await this.writePolicy(policy, { quiet: true });
                    this.policy = policy;
                    this.logPolicyEntry('rewritten', 'policy', `session=${this.app.sessionId} reason=legacy-format`, 'WARN');
                } catch (saveError) {
                    this.app.utils.logToFile(`Policy rewrite failed: ${saveError.message}`, 'WARN');
                }
            }
            const priorityList = Object.keys(policy.module_priorities).sort().map(id => `${id}:${policy.module_priorities[id]}`).join(',');
            const policyKey = `${policy.order_mode}|${policy.disabled_modules.join(',')}|${priorityList}`;
            if (this.app.lastPolicyLog !== policyKey) {
                this.app.lastPolicyLog = policyKey;
                const summary = `mode=${policy.order_mode} modules=[${policy.disabled_modules.join(',')}] priorities=[${priorityList}] source=${source} session=${this.app.sessionId}`;
                this.logPolicyEntry('loaded', 'policy', summary, 'INFO');
            }
            return policy;
        } catch (error) {
            this.logPolicyEntry('load invalid', 'policy', `session=${this.app.sessionId} source=${source} ${raw || error.message}`, 'WARN');
            const fallback = this.app.utils.emptyPolicy();
            try {
                await this.writePolicy(fallback, { quiet: true });
                this.policy = fallback;
                this.logPolicyEntry('rewritten', 'policy', `session=${this.app.sessionId} reason=invalid`, 'WARN');
            } catch (saveError) {
                this.app.utils.logToFile(`Policy rewrite failed: ${saveError.message}`, 'WARN');
            }
            return fallback;
        }
    }

    async writePolicy(policy, options = {}) {
        const path = this.policyPath();
        const normalized = JSON.stringify(policy, null, 2);
        const encoded = btoa(unescape(encodeURIComponent(normalized)));
        const tmp = `${CONFIG.LOG_DIR}/.policy.tmp`;
        let usedBinary = false;
        try {
            await this.app.utils.execCommand(`mkdir -p "${CONFIG.LOG_DIR}" && echo '${encoded}' | base64 -d > "${tmp}" && chmod 644 "${tmp}" && "${CONFIG.BINARY}" policy import < "${tmp}" && rm -f "${tmp}"`);
            usedBinary = true;
        } catch (error) {
            await this.app.utils.execCommand(`mkdir -p "${CONFIG.LOG_DIR}" && echo '${encoded}' | base64 -d > "${path}" && chmod 644 "${path}" && rm -f "${tmp}"`);
            if (!options.quiet) this.app.utils.logToFile(`Policy binary save unavailable, wrote JSON directly: ${error.message}`, 'WARN');
        }
        return { usedBinary };
    }

    async savePolicy() {
        try {
            const policy = this.app.utils.normalizePolicy(this.policy);
            const { usedBinary } = await this.writePolicy(policy);
            this.policy = policy;
            const priorityList = Object.keys(policy.module_priorities).sort().map(id => `${id}:${policy.module_priorities[id]}`).join(',');
            this.app.lastPolicyLog = `${policy.order_mode}|${policy.disabled_modules.join(',')}|${priorityList}`;
            this.logPolicyEntry('saved', 'policy', `mode=${policy.order_mode} modules=[${policy.disabled_modules.join(',')}] priorities=[${priorityList}] via=${usedBinary ? 'binary' : 'json'}`, 'INFO');
            if (usedBinary) {
                this.app.utils.showToast('Policy saved. Reboot to apply.', 'success');
            } else {
                this.app.utils.showToast('Policy saved to file. Update OverlayFSx binary for this to take effect.', 'warning');
            }
            await this.update();
            return true;
        } catch (error) {
            this.app.utils.showToast(`Invalid policy: ${error.message}`, 'error');
            return false;
        }
    }

    async exportPolicy() {
        try {
            const raw = await this.app.utils.execCommand(`"${CONFIG.BINARY}" policy show --raw 2>/dev/null`);
            const policy = this.app.utils.parseJson(raw);
            if (!policy) throw new Error('binary policy output unavailable');
            await this.app.utils.copyToClipboard(JSON.stringify(policy, null, 2), 'Policy copied');
        } catch (error) {
            try {
                const policy = this.app.utils.normalizePolicy(this.policy);
                const ok = await this.app.utils.copyToClipboard(JSON.stringify(policy, null, 2), null);
                if (ok) this.app.utils.showToast('Policy copied from WebUI. Update OverlayFSx binary for full policy support.', 'warning');
                this.app.utils.logToFile(`Policy export fell back to WebUI: ${error.message}`, 'WARN');
            } catch (fallbackError) {
                this.app.utils.showToast(`Policy export failed: ${fallbackError.message}`, 'error');
            }
        }
    }

    compareModuleIds(a, b) {
        const al = String(a || '').toLowerCase();
        const bl = String(b || '').toLowerCase();
        return al.localeCompare(bl) || String(a || '').localeCompare(String(b || ''));
    }

    orderedModuleIds(values = this.policy?.module_priorities || {}, mode = this.policy?.order_mode) {
        const ids = [...new Set([
            ...(this.moduleIds || []),
            ...(this.policy?.disabled_modules || []),
            ...Object.keys(values || {})
        ])].filter(id => this.app.utils.validModuleId(id)).sort((a, b) => this.compareModuleIds(a, b));
        if (mode !== 'manual') return ids;

        const unpinned = ids.filter(id => !(Number.isInteger(values[id]) && values[id] > 0));
        const pinned = ids
            .filter(id => Number.isInteger(values[id]) && values[id] > 0)
            .map(id => ({ id, p: values[id] }))
            .sort((a, b) => a.p - b.p || this.compareModuleIds(a.id, b.id));

        const slots = new Array(ids.length).fill(null);
        for (const item of pinned) {
            let idx = Math.min(Math.max(item.p - 1, 0), slots.length - 1);
            if (slots[idx]) {
                let found = -1;
                for (let i = idx + 1; i < slots.length; i++) if (!slots[i]) { found = i; break; }
                if (found === -1) for (let i = idx - 1; i >= 0; i--) if (!slots[i]) { found = i; break; }
                idx = found;
            }
            if (idx >= 0) slots[idx] = item.id;
        }
        let u = 0;
        for (let i = 0; i < slots.length; i++) {
            if (!slots[i]) slots[i] = unpinned[u++] || null;
        }
        return slots.filter(Boolean);
    }

    async openOrderPolicy() {
        const esc = this.app.utils.escapeHTML;
        const priorities = { ...(this.policy.module_priorities || {}) };
        const ids = this.orderedModuleIds();
        const rows = ids.map((id) => {
            const hasValue = Number.isInteger(priorities[id]) && priorities[id] > 0;
            const value = hasValue ? priorities[id] : '';
            const name = this.moduleNames?.[id] && this.moduleNames[id] !== id ? this.moduleNames[id] : '';
            return `
                <div class="order-row" data-order-row="${esc(id)}">
                    <div class="pick-main">
                        <span class="pick-name">${esc(name || id)}</span>
                        <span class="pick-sub">${name ? `${esc(id)} · ` : ''}${this.policy.disabled_modules.includes(id) ? 'Skipped on next boot' : 'Lower number loads first'}</span>
                    </div>
                    <input class="order-input" type="number" min="1" max="9999" value="${value}" placeholder="Auto" data-order-id="${esc(id)}" aria-label="Priority for ${esc(id)}">
                </div>
            `;
        }).join('');
        const content = `
            <div class="pick-sheet">
                <div class="pick-note">Auto keeps the current module ID order. Manual uses priority numbers. Number 1 loads first and wins conflicts.</div>
                <div class="pick-warn">Apply saves and reorders the list. Leave a number blank to keep that module in normal ID order after prioritized modules. IDs can use letters, numbers, dot, underscore, and dash.</div>
                <div class="order-mode-row">
                    <span>Mode</span>
                    <div class="segmented" id="policy-order-mode" data-value="${this.policy.order_mode === 'manual' ? 'manual' : 'auto'}">
                        <span class="seg-indicator" aria-hidden="true"></span>
                        <button type="button" class="seg-btn ${this.policy.order_mode !== 'manual' ? 'is-active' : ''}" data-order-mode="auto">Auto</button>
                        <button type="button" class="seg-btn ${this.policy.order_mode === 'manual' ? 'is-active' : ''}" data-order-mode="manual">Manual</button>
                    </div>
                </div>
                <div class="pick-list order-list" id="policy-order-list">
                    ${rows || '<div class="pick-empty">No modules found. Mount the image to load module IDs.</div>'}
                </div>
            </div>
        `;

        let appliedMode = this.policy.order_mode === 'manual' ? 'manual' : 'auto';
        let appliedPriorities = { ...priorities };
        const signature = (mode, values) => {
            const ids = Object.keys(values).sort();
            return JSON.stringify([mode, ...ids.map(id => [id, values[id]])]);
        };
        const readValues = () => {
            const values = {};
            document.querySelectorAll('#modal-container [data-order-id]').forEach(input => {
                const id = input.dataset.orderId;
                const raw = String(input.value || '').trim();
                if (!raw || !this.app.utils.validModuleId(id)) return;
                const value = Number.parseInt(raw, 10);
                if (!Number.isInteger(value) || value < 1 || value > 9999) return;
                values[id] = value;
            });
            return values;
        };
        const sortIds = (mode, values) => this.orderedModuleIds(values, mode);

        let applyBtn = null;
        const resultPromise = this.app.utils.showModal('Mount order', content, [
            { text: 'Close', type: 'secondary', result: false },
            { text: 'Apply', type: 'primary', result: true, close: false, onClick: async () => {
                if (!applyBtn || applyBtn.disabled) return;
                const nextMode = modeWrap?.dataset.value === 'manual' ? 'manual' : 'auto';
                const nextPriorities = readValues();
                const ordered = sortIds(nextMode, nextPriorities);
                const total = ordered.length;
                const normalized = { ...nextPriorities };
                if (nextMode === 'manual') {
                    Object.keys(normalized).forEach(id => {
                        if (normalized[id] > total) normalized[id] = total;
                    });
                    document.querySelectorAll('#modal-container [data-order-id]').forEach(input => {
                        const id = input.dataset.orderId;
                        input.value = Number.isInteger(normalized[id]) ? String(normalized[id]) : '';
                    });
                }
                const commands = [];
                if (nextMode !== appliedMode) commands.push(`"${CONFIG.BINARY}" policy set-order ${nextMode}`);
                const ids = new Set([...Object.keys(appliedPriorities), ...Object.keys(normalized)]);
                [...ids].sort().forEach(id => {
                    const before = Number.isInteger(appliedPriorities[id]) ? appliedPriorities[id] : 0;
                    const after = Number.isInteger(normalized[id]) ? normalized[id] : 0;
                    if (before === after || !this.app.utils.validModuleId(id)) return;
                    if (after > 0) commands.push(`"${CONFIG.BINARY}" policy set-priority '${id}' ${after}`);
                    else commands.push(`"${CONFIG.BINARY}" policy clear-priority '${id}'`);
                });

                const previous = { order_mode: this.policy.order_mode, module_priorities: { ...(this.policy.module_priorities || {}) } };
                this.policy.order_mode = nextMode;
                this.policy.module_priorities = normalized;
                let saved = false;
                if (commands.length === 0) {
                    saved = true;
                } else {
                    try {
                        await this.app.utils.execCommand(commands.join(' && '));
                        const priorityList = Object.keys(normalized).sort().map(id => `${id}:${normalized[id]}`).join(',');
                        this.app.lastPolicyLog = `${nextMode}|${(this.policy.disabled_modules || []).join(',')}|${priorityList}`;
                        this.logPolicyEntry('saved order', 'policy', `mode=${nextMode} priorities=[${priorityList}] via=binary-cmd`, 'INFO');
                        this.app.utils.showToast('Policy saved. Reboot to apply.', 'success', 3000, false);
                        await this.update();
                        saved = true;
                    } catch (error) {
                        this.app.utils.logToFile(`Policy binary commands unavailable, falling back to import: ${error.message}`, 'WARN');
                        saved = await this.savePolicy();
                    }
                }
                if (!saved) {
                    this.policy.order_mode = previous.order_mode;
                    this.policy.module_priorities = previous.module_priorities;
                    syncDirty();
                    return;
                }
                appliedMode = nextMode;
                appliedPriorities = { ...normalized };
                const rows = ordered.map(id => list?.querySelector(`[data-order-row="${CSS.escape(id)}"]`)).filter(Boolean);
                const first = new Map();
                rows.forEach(row => first.set(row, row.getBoundingClientRect()));
                rows.forEach(row => list.appendChild(row));
                rows.forEach(row => {
                    const last = row.getBoundingClientRect();
                    const delta = (first.get(row)?.top || 0) - last.top;
                    if (!delta) return;
                    row.animate([
                        { transform: `translateY(${delta}px)` },
                        { transform: 'translateY(0)' }
                    ], { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
                });
                syncDirty();
            } }
        ]);

        const modeWrap = document.getElementById('policy-order-mode');
        const list = document.getElementById('policy-order-list');
        applyBtn = document.querySelector('#modal-container .sheet-foot button[data-result="true"]');
        const syncDirty = () => {
            const mode = modeWrap?.dataset.value === 'manual' ? 'manual' : 'auto';
            const dirty = signature(mode, readValues()) !== signature(appliedMode, appliedPriorities);
            if (applyBtn) {
                applyBtn.disabled = !dirty;
                applyBtn.classList.toggle('is-idle', !dirty);
            }
            list?.classList.toggle('is-disabled', mode !== 'manual');
            modeWrap?.querySelectorAll('[data-order-mode]').forEach(btn => {
                btn.classList.toggle('is-active', btn.dataset.orderMode === mode);
            });
        };
        modeWrap?.querySelectorAll('[data-order-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!modeWrap) return;
                modeWrap.dataset.value = btn.dataset.orderMode === 'manual' ? 'manual' : 'auto';
                syncDirty();
            });
        });
        list?.querySelectorAll('[data-order-id]').forEach(input => {
            input.addEventListener('input', syncDirty);
            input.addEventListener('change', syncDirty);
        });
        syncDirty();
        await resultPromise;
    }

    async openModulePolicy() {
        const esc = this.app.utils.escapeHTML;
        const knownIds = this.moduleIds || [];
        const known = new Set(knownIds);
        const canVerify = !!this.info?.status?.mounted;
        const disabled = (this.policy.disabled_modules || []).filter(id => this.app.utils.validModuleId(id));
        const stale = canVerify ? disabled.filter(id => !known.has(id)) : [];
        const unknown = !canVerify ? disabled : [];
        const selected = new Set(disabled);
        const items = knownIds.map(id => `
            <label class="pick-row" data-pick-name="${esc(id.toLowerCase())}">
                <input type="checkbox" class="pick-check" data-policy-module="${esc(id)}" ${selected.has(id) ? 'checked' : ''}>
                <span class="pick-main">
                    <span class="pick-name">${esc(id)}</span>
                    <span class="pick-sub">Tap to skip on next boot</span>
                </span>
                <span class="pick-mark" aria-hidden="true"></span>
            </label>
        `).join('');

        const content = `
            <div class="pick-sheet">
                <div class="pick-note">${canVerify ? 'Select modules to skip on next boot.' : 'Image not mounted. Mount it to pick modules, add an ID, or remove saved entries below.'}</div>
                <div class="pick-warn">Only add real IDs. Random names can break your setup. All add attempts are logged.</div>
                <div class="pick-add-row">
                    <input id="policy-module-add" class="policy-input pick-filter" placeholder="Add module ID">
                    <button class="small-btn" id="policy-module-add-btn" type="button">Add</button>
                </div>
                ${knownIds.length > 6 ? `<input id="policy-module-filter" class="policy-input pick-filter" placeholder="Search modules">` : ''}
                <div class="pick-list" id="policy-module-list">
                    ${items || `<div class="pick-empty">${canVerify ? 'No modules found in image.' : 'Module list unavailable.'}</div>`}
                </div>
                ${unknown.length ? `
                <div class="pick-stale">
                    <div class="pick-stale-title">Saved entries</div>
                    ${unknown.map(name => `
                        <label class="pick-row is-stale">
                            <input type="checkbox" class="pick-check" data-policy-stale-module="${esc(name)}" checked>
                            <span class="pick-main">
                                <span class="pick-name">${esc(name)}</span>
                                <span class="pick-sub">Image not mounted. Uncheck to remove.</span>
                            </span>
                            <span class="pick-mark" aria-hidden="true"></span>
                        </label>
                    `).join('')}
                </div>` : ''}
                ${stale.length ? `
                <div class="pick-stale">
                    <div class="pick-stale-title">Removed from image</div>
                    ${stale.map(name => `
                        <label class="pick-row is-stale">
                            <input type="checkbox" class="pick-check" data-policy-stale-module="${esc(name)}" checked>
                            <span class="pick-main">
                                <span class="pick-name">${esc(name)}</span>
                                <span class="pick-sub">Not found now. Uncheck to remove.</span>
                            </span>
                            <span class="pick-mark" aria-hidden="true"></span>
                        </label>
                    `).join('')}
                </div>` : ''}
            </div>
        `;

        let selectedModules = null;
        const resultPromise = this.app.utils.showModal('Skip modules', content, [
            { text: 'Cancel', type: 'secondary', result: false },
            { text: 'Apply', type: 'primary', result: true }
        ]);

        const filter = document.getElementById('policy-module-filter');
        const list = document.getElementById('policy-module-list');
        filter?.addEventListener('input', () => {
            const q = filter.value.trim().toLowerCase();
            list?.querySelectorAll('.pick-row').forEach(row => {
                const name = row.dataset.pickName || row.querySelector('.pick-name')?.textContent?.toLowerCase() || '';
                row.style.display = !q || name.includes(q) ? '' : 'none';
            });
        });

        const bindPick = input => {
            const row = input.closest('.pick-row');
            const sync = () => row?.classList.toggle('is-selected', input.checked);
            input.addEventListener('change', sync);
            sync();
        };
        document.querySelectorAll('#modal-container .pick-check').forEach(bindPick);

        const addInput = document.getElementById('policy-module-add');
        const addBtn = document.getElementById('policy-module-add-btn');
        const addModule = async () => {
            const id = (addInput?.value || '').trim();
            if (!id || addBtn?.disabled) return;
            if (addBtn) addBtn.disabled = true;
            try {
                this.logPolicyEntry('add attempt', 'module', id, 'INFO');
                if (!this.app.utils.validModuleId(id)) {
                    this.logPolicyEntry('add rejected', 'module', id, 'WARN');
                    this.app.utils.showToast('Invalid module ID', 'error');
                    return;
                }
                const exists = document.querySelector(`#modal-container [data-policy-module="${CSS.escape(id)}"], #modal-container [data-policy-stale-module="${CSS.escape(id)}"]`);
                if (exists) {
                    exists.checked = true;
                    exists.dispatchEvent(new Event('change'));
                    addInput.value = '';
                    return;
                }
                if (!(await this.moduleExists(id))) {
                    this.logPolicyEntry('add missing', 'module', id, 'WARN');
                    this.app.utils.showToast('Module not found', 'error');
                    return;
                }
                if (!list) return;
                const empty = list.querySelector('.pick-empty');
                if (empty) empty.remove();
                const row = document.createElement('label');
                row.className = 'pick-row';
                row.dataset.pickName = id.toLowerCase();
                row.innerHTML = `
                    <input type="checkbox" class="pick-check" data-policy-module="${esc(id)}" checked>
                    <span class="pick-main">
                        <span class="pick-name">${esc(id)}</span>
                        <span class="pick-sub">Added manually</span>
                    </span>
                    <span class="pick-mark" aria-hidden="true"></span>
                `;
                list.prepend(row);
                const input = row.querySelector('.pick-check');
                if (input) bindPick(input);
                this.logPolicyEntry('add found', 'module', id, 'INFO');
                addInput.value = '';
            } finally {
                if (addBtn) addBtn.disabled = false;
            }
        };
        addBtn?.addEventListener('click', addModule);
        addInput?.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            addModule();
        });

        const snapshot = () => {
            const next = [];
            document.querySelectorAll('[data-policy-module]:checked').forEach(input => next.push(input.dataset.policyModule));
            document.querySelectorAll('[data-policy-stale-module]:checked').forEach(input => next.push(input.dataset.policyStaleModule));
            selectedModules = [...new Set(next.filter(id => this.app.utils.validModuleId(id)))];
        };
        document.querySelector('#modal-container .sheet-foot button[data-result="true"]')?.addEventListener('click', snapshot, true);

        const result = await resultPromise;
        if (!result || !selectedModules) return;
        const before = new Set(disabled);
        const after = new Set(selectedModules);
        const commands = [];
        [...after].sort().forEach(id => { if (!before.has(id)) commands.push(`"${CONFIG.BINARY}" policy disable-module '${id}'`); });
        [...before].sort().forEach(id => { if (!after.has(id)) commands.push(`"${CONFIG.BINARY}" policy enable-module '${id}'`); });
        if (commands.length === 0) return;
        const previous = this.policy.disabled_modules;
        this.policy.disabled_modules = selectedModules;
        let saved = false;
        try {
            await this.app.utils.execCommand(commands.join(' && '));
            const priorityList = Object.keys(this.policy.module_priorities || {}).sort().map(id => `${id}:${this.policy.module_priorities[id]}`).join(',');
            this.app.lastPolicyLog = `${this.policy.order_mode}|${selectedModules.join(',')}|${priorityList}`;
            this.logPolicyEntry('saved', 'modules', selectedModules.join(','), 'INFO');
            this.app.utils.showToast('Policy saved. Reboot to apply.', 'success');
            await this.update();
            saved = true;
        } catch (error) {
            this.app.utils.logToFile(`Policy binary command unavailable, falling back to JSON save: ${error.message}`, 'WARN');
            saved = await this.savePolicy();
        }
        if (!saved) {
            this.policy.disabled_modules = previous;
        }
    }

    async toggleCoreRemoval() {
        const { removePending } = this.info;
        const moduleId = this.app.utils.validModuleId(this.info.moduleId) ? this.info.moduleId : CORE_MODULE_ID;
        const target = `${CONFIG.MODULES_DIR}/${moduleId}/remove`;
        if (removePending) {
            try {
                await this.app.utils.execCommand(`rm -f "${target}"`);
                this.app.utils.logToFile(`Core module restored from removal: ${moduleId}`, 'INFO');
                this.app.utils.showToast('Core module restored', 'success', 3000, false);
                await this.update();
            } catch (error) {
                this.app.utils.logToFile(`Restoration failed: ${error.message}`, 'ERROR');
                this.app.utils.showToast(`Failed: ${error.message}`, 'error');
            }
            return;
        }

        const ok = await this.app.utils.confirmAction(
            'Uninstall core module?',
            'The overlay system will be disabled and removed on the next reboot.',
            'Uninstall'
        );
        if (!ok) return;

        try {
            await this.app.utils.execCommand(`touch "${target}"`);
            this.app.utils.logToFile(`Core module queued for removal: ${moduleId}`, 'WARN');
            this.app.utils.showToast('Core module queued for removal', 'success', 3000, false);
            await this.update();
        } catch (error) {
            this.app.utils.logToFile(`Uninstall trigger failure: ${error.message}`, 'ERROR');
            this.app.utils.showToast(`Failed: ${error.message}`, 'error');
        }
    }

    async optimize(btn) {
        if (this.info.optimizeScheduled || btn.disabled) return;
        const ok = await this.app.utils.confirmAction(
            'Compact storage?',
            'The modules image is compacted on the next boot, while it is still unmounted and safe to replace.<br><br><strong>Reboot required</strong> to apply.',
            'Schedule'
        );
        if (!ok) return;

        const original = btn.textContent;
        btn.textContent = 'Scheduling...';
        btn.disabled = true;
        let scheduled = false;

        try {
            const command = `mkdir -p "${CONFIG.LOG_DIR}" && : > "${CONFIG.LOG_DIR}/optimize"`;
            await this.app.utils.execCommand(command);
            this.info.optimizeScheduled = true;
            scheduled = true;
            this.app.utils.logToFile(`Storage compaction scheduled (${CONFIG.LOG_DIR}/optimize)`, 'INFO');
            this.app.utils.showToast('Compaction scheduled, reboot to apply', 'success', 3000, false);
            await this.update();
        } catch (error) {
            this.app.utils.logToFile(`Optimization scheduling failure: ${error.message}`, 'ERROR');
            this.app.utils.showToast(`Failed: ${error.message}`, 'error');
        } finally {
            if (!scheduled) {
                btn.textContent = original;
                btn.disabled = false;
            }
        }
    }

    parseLogName(name) {
        const match = String(name).match(/^overlayfsx-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d+)\.log$/);
        if (!match) return { boot: '', day: '', time: '', name };
        const hour = parseInt(match[1], 10);
        const suffix = hour >= 12 ? 'PM' : 'AM';
        const h12 = hour % 12 || 12;
        return {
            boot: match[5],
            day: match[4],
            time: `${String(h12).padStart(2, '0')}:${match[2]}:${match[3]} ${suffix}`,
            name
        };
    }

    logFileLabel(name) {
        const meta = this.parseLogName(name);
        if (!meta.boot) return name;
        return meta.time ? `Boot ${meta.boot} - ${meta.time}, day ${meta.day}` : `Boot ${meta.boot}`;
    }

    openLogPicker(files, selected, onSelect) {
        const esc = this.app.utils.escapeHTML;
        document.getElementById('log-picker-layer')?.remove();
        const layer = document.createElement('div');
        layer.id = 'log-picker-layer';
        layer.className = 'sheet-layer log-picker-layer';
        const rows = files.map(name => {
            const meta = this.parseLogName(name);
            const label = meta.boot ? `Boot ${meta.boot}` : 'Log';
            const detail = name;
            const current = name === selected ? ' selected' : '';
            const tag = name === selected ? '<span class="log-file-tag">Viewing</span>' : '';
            return `<button class="log-file-item${current}" data-log="${esc(name)}"><span class="log-file-name">${esc(label)}</span><span class="log-file-meta">${esc(detail)}</span>${tag}</button>`;
        }).join('');
        layer.innerHTML = `
            <div class="sheet-backdrop"></div>
            <div class="sheet log-picker-sheet">
                <div class="sheet-head">
                    <span class="sheet-title">Select log</span>
                    <button class="sheet-close" aria-label="Close">Close</button>
                </div>
                <div class="sheet-body">
                    <div class="log-picker-hint">Newest first. Pick a boot log to view.</div>
                    <div class="log-picker-list">${rows}</div>
                </div>
            </div>
        `;
        document.body.appendChild(layer);
        const close = () => layer.remove();
        layer.querySelector('.sheet-backdrop').addEventListener('click', close);
        layer.querySelector('.sheet-close').addEventListener('click', close);
        layer.querySelectorAll('.log-file-item').forEach(item => {
            item.addEventListener('click', async () => {
                const name = item.dataset.log;
                close();
                await onSelect(name);
            });
        });
    }

    async scanLogFiles() {
        const raw = await this.app.utils.execCommand(`ls -1 "${CONFIG.LOG_DIR}/logs" 2>/dev/null || true`);
        this.logFiles = raw.split('\n')
            .map(line => line.trim())
            .filter(name => this.app.utils.validLogName(name))
            .sort((a, b) => (parseInt(this.parseLogName(b).boot, 10) || 0) - (parseInt(this.parseLogName(a).boot, 10) || 0));
        return this.logFiles;
    }

    safeLogName(name) {
        const safeName = String(name).replace(/[^a-zA-Z0-9._-]/g, '');
        return safeName === name ? safeName : '';
    }

    async readLogFile(name) {
        const safeName = this.safeLogName(name);
        if (!safeName) throw new Error('Invalid log name');
        return this.app.utils.execCommand(`cat "${CONFIG.LOG_DIR}/logs/${safeName}" 2>/dev/null || true`);
    }

    async viewLogs() {
        try {
            const files = await this.scanLogFiles();
            if (!files.length) {
                this.app.utils.showToast('No logs found', 'error');
                return;
            }
            const selected = files.includes(this.selectedLogFile) ? this.selectedLogFile : files[0];
            this.selectedLogFile = selected;
            const esc = this.app.utils.escapeHTML;
            let currentLogs = await this.readLogFile(selected);
            const content = `
                <div class="log-select-btn" id="pick-log" role="button" tabindex="0" aria-label="Select log">
                    <span class="log-select-text">
                        <span class="log-select-label">Selected log</span>
                        <span class="log-select-value" id="log-select-value">${esc(this.logFileLabel(selected))}</span>
                    </span>
                    <span class="log-tools">
                        <button class="soft-btn icon-btn" id="refresh-logs" title="Refresh logs" aria-label="Refresh logs">${icon('refresh')}</button>
                        <button class="soft-btn icon-btn" id="copy-logs" title="Copy log" aria-label="Copy log">${icon('copy')}</button>
                    </span>
                </div>
                <div class="log-view" id="log-content">${this.formatLogs(currentLogs)}</div>
            `;
            const promise = this.app.utils.showModal('OverlayFS Enhanced logs', content);
            const selectedValue = document.getElementById('log-select-value');
            const view = document.getElementById('log-content');
            const selectLog = async name => {
                this.selectedLogFile = name;
                if (selectedValue) selectedValue.textContent = this.logFileLabel(name);
                try {
                    currentLogs = await this.readLogFile(name);
                    if (view) view.innerHTML = this.formatLogs(currentLogs);
                } catch (error) {
                    this.app.utils.showToast(`Failed to read log: ${error.message}`, 'error');
                }
            };

            const picker = document.getElementById('pick-log');
            picker?.addEventListener('click', event => {
                if (event.target.closest('.log-tools')) return;
                this.openLogPicker(this.logFiles, this.selectedLogFile, selectLog);
            });
            picker?.addEventListener('keydown', event => {
                if (event.target.closest('.log-tools')) return;
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                this.openLogPicker(this.logFiles, this.selectedLogFile, selectLog);
            });

            document.getElementById('refresh-logs')?.addEventListener('click', async event => {
                const btn = event.currentTarget;
                btn.classList.add('is-refreshing');
                btn.disabled = true;
                try {
                    const refreshed = await this.scanLogFiles();
                    if (!refreshed.length) {
                        this.app.utils.showToast('No logs found', 'error');
                        return;
                    }
                    if (!refreshed.includes(this.selectedLogFile)) this.selectedLogFile = refreshed[0];
                    if (selectedValue) selectedValue.textContent = this.logFileLabel(this.selectedLogFile);
                    currentLogs = await this.readLogFile(this.selectedLogFile);
                    if (view) view.innerHTML = this.formatLogs(currentLogs);
                    this.app.utils.showToast('Logs refreshed', 'success');
                } catch (error) {
                    this.app.utils.showToast('Refresh failed', 'error');
                } finally {
                    btn.classList.remove('is-refreshing');
                    btn.disabled = false;
                }
            });

            document.getElementById('copy-logs')?.addEventListener('click', async () => {
                await this.app.utils.copyToClipboard(currentLogs, 'Log copied');
            });

            await promise;
        } catch (error) {
            this.app.utils.showToast(`Failed to read logs: ${error.message}`, 'error');
        }
    }

    async update() {
        await this.loadData();
        const content = document.getElementById('page-content');
        if (content) content.innerHTML = this.buildHTML();
        await this.bindEvents();
    }
}
