export class Utils {
    static async execCommand(command) {
        return new Promise((resolve, reject) => {
            if (typeof ksu === 'undefined' || typeof ksu.exec !== 'function') {
                reject(new Error('ksu bridge unavailable'));
                return;
            }
            const callbackName = `exec_cb_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
            window[callbackName] = function(errno, stdout, stderr) {
                delete window[callbackName];
                if (errno !== 0) reject(new Error(stderr || `Error ${errno}`));
                else resolve(stdout);
            };
            try {
                ksu.exec(command, '{}', callbackName);
            } catch (error) {
                delete window[callbackName];
                reject(error);
            }
        });
    }

    static parseJson(raw) {
        if (typeof raw !== 'string') return null;
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start === -1 || end === -1 || end < start) return null;
        try {
            return JSON.parse(raw.substring(start, end + 1));
        } catch {
            return null;
        }
    }

    static async isImageMounted(mntDir = CONFIG.MNT_DIR) {
        return this.execCommand(`mountpoint -q "${mntDir}" && echo "1"`)
            .then(() => true)
            .catch(() => false);
    }

    static async readMountResult() {
        try {
            const raw = await this.execCommand(`cat "${CONFIG.LOG_DIR}/mount-result.json" 2>/dev/null`);
            return this.parseJson(raw);
        } catch {
            return null;
        }
    }

    static async inspectRaw() {
        try {
            const raw = await this.execCommand(`"${CONFIG.BINARY}" inspect -r 2>/dev/null`);
            const data = this.parseJson(raw);
            return data?.status === 'success' ? data : null;
        } catch {
            return null;
        }
    }

    static getModuleInfo() {
        try {
            if (typeof ksu !== 'undefined' && typeof ksu.moduleInfo === 'function') {
                const info = ksu.moduleInfo();
                const parsed = info ? (typeof info === 'string' ? JSON.parse(info) : info) : null;
                if (parsed?.id && parsed.id !== '-') return parsed;
            }
        } catch {}
        return null;
    }

    static getCoreModuleId() {
        const info = this.getModuleInfo();
        return this.validModuleId(info?.id) ? info.id : 'meta-overlayfsx';
    }

    static async getPendingFlags(moduleId = this.getCoreModuleId()) {
        const safeId = this.validModuleId(moduleId) ? moduleId : 'meta-overlayfsx';
        try {
            const command = `u=0; o=0; if [ -f "${CONFIG.MODULES_DIR}/${safeId}/update" ] || [ -d "/data/adb/modules_update/${safeId}" ]; then u=1; fi; [ -f "${CONFIG.LOG_DIR}/optimize" ] && o=1; echo "$u|$o"`;
            const [u, o] = (await this.execCommand(command)).trim().split('|');
            return { coreUpdatePending: u === '1', optimizeScheduled: o === '1' };
        } catch {
            return { coreUpdatePending: false, optimizeScheduled: false };
        }
    }

    static emptyPolicy() {
        return { disabled_modules: [], order_mode: 'auto', module_priorities: {} };
    }

    static normalizePolicy(raw) {
        const source = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('JSON object required');
        const parsed = { ...source };
        delete parsed.disabled_partitions;
        const allowed = ['disabled_modules', 'order_mode', 'module_priorities'];
        for (const key of Object.keys(parsed)) {
            if (!allowed.includes(key)) throw new Error(`Unknown key: ${key}`);
        }
        const value = parsed.disabled_modules ?? [];
        if (!Array.isArray(value)) throw new Error('disabled_modules must be an array');
        const disabled_modules = [];
        for (const item of value) {
            if (typeof item !== 'string') throw new Error('disabled_modules must contain strings');
            const name = item.trim();
            if (!name) continue;
            if (!this.validModuleId(name)) throw new Error(`Invalid disabled_modules value: ${name}`);
            if (!disabled_modules.includes(name)) disabled_modules.push(name);
        }
        let orderMode = parsed.order_mode ?? 'auto';
        if (typeof orderMode !== 'string') throw new Error('order_mode must be auto or manual');
        orderMode = orderMode.trim().toLowerCase();
        if (orderMode === '') orderMode = 'auto';
        if (!['auto', 'manual'].includes(orderMode)) throw new Error('order_mode must be auto or manual');

        const prioritiesRaw = parsed.module_priorities ?? {};
        if (!prioritiesRaw || typeof prioritiesRaw !== 'object' || Array.isArray(prioritiesRaw)) {
            throw new Error('module_priorities must be an object');
        }
        const module_priorities = {};
        for (const [key, val] of Object.entries(prioritiesRaw)) {
            if (!this.validModuleId(key)) throw new Error(`Invalid module_priorities key: ${key}`);
            if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 9999) {
                throw new Error(`Invalid module_priorities value: ${key}`);
            }
            module_priorities[key] = val;
        }
        return { disabled_modules, order_mode: orderMode, module_priorities };
    }

    static async readPolicyRaw() {
        let raw = '';
        let source = 'file';
        try {
            const out = await this.execCommand(`"${CONFIG.BINARY}" policy show --raw 2>/dev/null`);
            const parsed = this.parseJson(out);
            if (parsed) {
                raw = JSON.stringify(parsed);
                source = 'binary';
            }
        } catch {}
        if (!raw) {
            raw = await this.execCommand(`cat "${CONFIG.LOG_DIR}/policy.json" 2>/dev/null || true`);
        }
        return { raw, source };
    }

    static async loadPolicy() {
        try {
            const { raw } = await this.readPolicyRaw();
            if (!raw || !raw.trim()) return this.emptyPolicy();
            return this.normalizePolicy(raw);
        } catch {
            return this.emptyPolicy();
        }
    }

    static async listModules(options = {}) {
        const mounted = await this.isImageMounted();
        if (!mounted) return [];
        const includeSizes = !!options.includeSizes;
        const sizeInit = includeSizes ? `sizes=$(du -sk "${CONFIG.MODULES_DIR}"/* 2>/dev/null); ` : '';
        const sizeCalc = includeSizes
            ? `if [ "$exists" = "1" ]; then size=$(echo "$sizes" | grep -w "$p" | awk '{print $1}'); fi; `
            : '';
        // Hide staged temp dirs; pattern follows rayrzy's pull request #1
        const command = `${sizeInit}ls -1 "${CONFIG.MNT_DIR}" 2>/dev/null | grep -v 'lost+found' | grep -v '_update$' | grep -v '_update[.]tmp$' | grep -v '_update[.]old$' | while read -r id; do [ -z "$id" ] && continue; [ -d "${CONFIG.MNT_DIR}/$id" ] || continue; case "$id" in ''|*[!A-Za-z0-9._-]*|[!A-Za-z0-9]*|*..*) continue ;; esac; p="${CONFIG.MODULES_DIR}/$id"; name=$(grep "^name=" "$p/module.prop" 2>/dev/null | cut -d'=' -f2-); exists=$([ -d "$p" ] && echo "1" || echo "0"); upd=$([ -f "$p/update" ] && echo "1" || echo "0"); rmv=$([ -f "$p/remove" ] && echo "1" || echo "0"); dis=$([ -f "$p/disable" ] && echo "1" || echo "0"); skip=$([ -f "$p/skip_mount" ] && echo "1" || echo "0"); size=0; ${sizeCalc}echo "$id|__NAME__|$name|__STAT__|$exists|$upd|$rmv|$dis|$skip|$size"; done`;
        const output = await this.execCommand(command);
        if (!output) return [];

        const modules = [];
        output.trim().split('\n').forEach(line => {
            if (!line.includes('|__NAME__|')) return;
            const parts = line.split('|__STAT__|');
            if (parts.length < 2) return;
            const [id, namePart] = parts[0].split('|__NAME__|');
            if (!this.validModuleId(id)) return;
            const [existsStr, updStr, rmvStr, disStr, skipStr = '0', sizeStr = '0'] = parts[1].split('|');
            const exists = existsStr === '1';
            modules.push({
                id,
                name: (namePart || '').trim() || id,
                enabled: exists ? disStr !== '1' : false,
                hasUpdate: updStr === '1',
                removePending: rmvStr === '1',
                existsInModulesDir: exists,
                skipMount: exists ? skipStr === '1' : false,
                sizeFormatted: this.formatBytes((parseInt(sizeStr) || 0) * 1024)
            });
        });
        modules.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
        return modules;
    }

    static pathLine(label, value) {
        const shown = value || 'Not resolved';
        return `
            <div class="path-row">
                <span><b>${label}</b><span class="path-value">${this.escapeHTML(shown)}</span></span>
                <button class="path-copy" data-copy="${this.escapeHTML(value)}">Copy</button>
            </div>
        `;
    }

    static bindCopyButtons(root = document) {
        root.querySelectorAll('.path-copy[data-copy]').forEach(btn => {
            btn.addEventListener('click', () => this.copyToClipboard(btn.dataset.copy));
        });
    }

    static async getStorageUsage(imgFile, mntDir) {
        try {
            const [mounted, exists] = await Promise.all([
                this.isImageMounted(mntDir),
                this.execCommand(`[ -f "${imgFile}" ] && echo "1"`).then(() => true).catch(() => false)
            ]);

            const base = {
                used: 0, total: 0, free: 0, percent: 0, diskUsed: 0,
                usedFormatted: '0 B', totalFormatted: '0 B', freeFormatted: '0 B', diskUsedFormatted: '0 B', mounted, exists
            };
            if (!exists) return base;

            const sizeRaw = await this.execCommand(
                `stat -c%s "${imgFile}" 2>/dev/null; echo "|"; du -sk "${imgFile}" 2>/dev/null | awk '{print $1}'`
            ).catch(() => '0|0');
            const [imgSize = '0', diskKb = '0'] = sizeRaw.split('|').map(v => v.trim());
            const total = parseInt(imgSize) || 0;
            const diskUsed = (parseInt(diskKb) || 0) * 1024;
            let used = 0;

            if (mounted) {
                const df = await this.execCommand(`df -k "${mntDir}" 2>/dev/null | tail -1`).catch(() => '');
                const parts = df.trim().split(/\s+/);
                if (parts.length >= 3) used = (parseInt(parts[2]) || 0) * 1024;
            } else {
                used = Math.round(total * 0.11);
            }

            const free = total - used;
            const percent = total > 0 ? Math.round((used / total) * 100) : 0;

            return {
                used, total, free, percent, diskUsed,
                usedFormatted: this.formatBytes(used),
                totalFormatted: this.formatBytes(total),
                freeFormatted: this.formatBytes(free),
                diskUsedFormatted: this.formatBytes(diskUsed),
                mounted, exists
            };
        } catch {
            return {
                used: 0, total: 0, free: 0, percent: 0, diskUsed: 0,
                usedFormatted: 'Error', totalFormatted: 'Error', freeFormatted: 'Error', diskUsedFormatted: 'Error',
                mounted: false, exists: false
            };
        }
    }

    static logToFile(message, level = 'INFO') {
        if (typeof ksu === 'undefined' || typeof ksu.exec !== 'function') return;
        if (!this.validLogPath(CONFIG.LOG_FILE)) return;
        const lvl = level.padEnd(5, ' ');
        const entry = `[${lvl} overlayfsx::webui] ${message}`.replace(/'/g, "'\\''").replace(/\n/g, ' ');
        ksu.exec(`echo '${entry}' >> "${CONFIG.LOG_FILE}"`, '{}', () => {});
    }

    static validModuleId(id) {
        const value = String(id || '');
        return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.includes('..') && value.length <= 64;
    }

    static validLogName(name) {
        return /^overlayfsx-\d{2}-\d{2}-\d{2}-\d{2}-\d+\.log$/.test(String(name || ''));
    }

    static validLogPath(path) {
        if (typeof CONFIG === 'undefined' || !CONFIG.LOG_DIR) return false;
        const dir = String(CONFIG.LOG_DIR).replace(/\/+$/, '');
        const value = String(path || '');
        const prefix = `${dir}/logs/`;
        if (!value.startsWith(prefix)) return false;
        return this.validLogName(value.slice(prefix.length));
    }

    static formatBytes(bytes, decimals = 1) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const index = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, index)).toFixed(decimals < 0 ? 0 : decimals))} ${sizes[index]}`;
    }

    static escapeHTML(str) {
        return String(str).replace(/[&<>'"]/g, tag => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
        }[tag]));
    }

    static showToast(message, type = 'info', duration = 3000, log = true) {
        if (log) {
            const level = type === 'error' ? 'ERROR' : (type === 'warning' ? 'WARN' : 'INFO');
            this.logToFile(message.replace(/<[^>]+>/g, ''), level);
        }
        const stack = document.getElementById('toast-container');
        if (!stack) return;

        const toast = document.createElement('div');
        toast.className = `app-toast ${type}`;
        const tag = { success: 'Done', error: 'Problem', warning: 'Heads up', info: 'Info' }[type] || 'Info';
        toast.innerHTML = '<span class="toast-tag"></span><span></span>';
        toast.children[0].textContent = tag;
        toast.children[1].textContent = message;
        stack.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('is-leaving');
            setTimeout(() => toast.remove(), 200);
        }, duration);
    }

    static showModal(title, content, buttons = []) {
        return new Promise(resolve => {
            const container = document.getElementById('modal-container');
            if (!container) { resolve(null); return; }

            const frame = document.querySelector('.app-frame');
            const scrollTop = frame ? frame.scrollTop : 0;
            document.body.classList.add('sheet-open');
            document.body.style.overflow = 'hidden';
            document.documentElement.style.overflow = 'hidden';
            if (frame) {
                frame.dataset.lockScroll = String(scrollTop);
                frame.style.overflow = 'hidden';
            }
            const layer = document.createElement('div');
            layer.className = 'sheet-layer';
            const safeButtons = buttons.map(btn => ({ ...btn, resultString: String(btn.result) }));

            layer.innerHTML = `
                <div class="sheet-backdrop"></div>
                <div class="sheet">
                    <div class="sheet-head">
                        <span class="sheet-title">${title}</span>
                        <button class="sheet-close" aria-label="Close">Close</button>
                    </div>
                    <div class="sheet-body">${content}</div>
                    ${safeButtons.length ? `
                    <div class="sheet-foot">
                        ${safeButtons.map(btn => `
                            <button class="action-btn ${btn.type === 'danger' ? 'danger' : btn.type === 'primary' ? 'primary' : 'soft'}"
                                    data-result="${btn.resultString}">${btn.text}</button>
                        `).join('')}
                    </div>
                    ` : ''}
                </div>
            `;
            container.appendChild(layer);

            let resolved = false;
            const close = result => {
                if (resolved) return;
                resolved = true;
                layer.classList.add('is-closing');
                setTimeout(() => {
                    layer.remove();
                    if (!container.querySelector('.sheet-layer')) {
                        document.body.classList.remove('sheet-open');
                        document.body.style.overflow = '';
                        document.documentElement.style.overflow = '';
                        if (frame) {
                            frame.style.overflow = '';
                            const top = Number(frame.dataset.lockScroll || 0);
                            delete frame.dataset.lockScroll;
                            frame.scrollTop = top;
                        }
                    }
                    resolve(result);
                }, 180);
            };

            layer.querySelector('.sheet-close').addEventListener('click', () => close(null));
            layer.querySelector('.sheet-backdrop').addEventListener('click', () => close(null));
            layer.querySelectorAll('.sheet-foot button').forEach(btn => {
                btn.addEventListener('click', () => {
                    const raw = btn.dataset.result;
                    const def = safeButtons.find(item => item.resultString === raw);
                    const result = raw === 'true' ? true : raw === 'false' ? false : raw === 'null' ? null : raw;
                    if (def?.onClick) def.onClick(result, btn, layer);
                    if (def?.close === false) return;
                    close(result);
                });
            });
        });
    }

    static async confirmAction(title, message, confirmText = 'Confirm', cancelText = 'Cancel') {
        return this.showModal(title, `<div class="muted">${message}</div>`, [
            { text: cancelText, type: 'secondary', result: false },
            { text: confirmText, type: 'danger', result: true }
        ]);
    }

    static async checkRoot() {
        try {
            const result = await this.execCommand('id');
            return result.includes('uid=0');
        } catch { return false; }
    }

    static async detectManager() {
        try {
            const command = `if [ -x /data/adb/apd ]; then name=APatch; ver=$(/data/adb/apd -V 2>/dev/null); elif command -v ksud >/dev/null 2>&1; then name=KernelSU; ver=$(ksud -V 2>/dev/null); elif [ -x /data/adb/ksud ]; then name=KernelSU; ver=$(/data/adb/ksud -V 2>/dev/null); elif [ -x /data/adb/ksu/bin/ksud ]; then name=KernelSU; ver=$(/data/adb/ksu/bin/ksud -V 2>/dev/null); else name=''; ver=$(magisk -V 2>/dev/null); fi; [ -n "$ver" ] || ver='-'; echo "$name|$ver"`;
            const [name, version] = (await this.execCommand(command)).trim().split('|');
            return { name: name || '', version: version || '-' };
        } catch {
            return { name: '', version: '-' };
        }
    }

    static async copyToClipboard(text, message = 'Copied to clipboard') {
        const notify = ok => {
            if (!ok) this.showToast('Copy failed', 'error');
            else if (message) this.showToast(message, 'success');
        };
        try {
            await navigator.clipboard.writeText(text);
            notify(true);
            return true;
        } catch {
            const area = Object.assign(document.createElement('textarea'), {
                value: text,
                className: 'hidden-textarea'
            });
            document.body.appendChild(area);
            area.select();
            area.setSelectionRange(0, 99999);
            try {
                const ok = document.execCommand('copy');
                document.body.removeChild(area);
                notify(ok);
                return ok;
            } catch {
                document.body.removeChild(area);
                notify(false);
                return false;
            }
        }
    }
}
