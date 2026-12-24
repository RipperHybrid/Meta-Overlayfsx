import { icon } from './icons.js';

export class ModulesPage {
    constructor(app) {
        this.app = app;
        this.modules = [];
        this.filter = '';
        this.loading = false;
        this.mountResult = null;
        this.policy = { disabled_modules: [], order_mode: 'auto', module_priorities: {} };
    }

    async render() {
        await this.loadModules();
        return this.buildHTML();
    }

    buildHTML() {
        const shown = this.filtered();
        const active = this.modules.filter(item => item.enabled && !item.removePending).length;

        return `
        <div class="page">
            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Your modules</div>
                        <div class="section-note">${active} active out of ${this.modules.length} stored</div>
                    </div>
                </div>
                <label class="search-box">
                    <span class="search-icon">${icon('search')}</span>
                    <input type="text" id="module-search" value="${this.app.utils.escapeHTML(this.filter)}" placeholder="Search by name or ID" autocomplete="off" spellcheck="false">
                </label>
                <div class="section-body" id="modules-content">${this.rows(shown)}</div>
            </section>
        </div>
        `;
    }

    rows(list) {
        if (!list.length) {
            return `<div class="empty-note">No modules match this search.</div>`;
        }
        return list.map(module => this.row(module)).join('');
    }

    row(module) {
        const esc = this.app.utils.escapeHTML;
        const name = esc(module.name || module.id);
        const id = esc(module.id);
        const badge = esc((module.name || module.id || '?').trim().charAt(0).toUpperCase());

        const state = this.mountState(module);

        const meta = [];
        if (module.id !== module.name) meta.push(id);
        if (module.skipMount || module.skipReason === 'skip_mount') meta.push('skip_mount');
        if (module.priority) meta.push(`priority ${module.priority}`);
        if (module.filesTotal !== undefined) meta.push(`${esc(module.filesLive)}/${esc(module.filesTotal)} files live`);
        if (module.filesOverridden) meta.push(`${module.filesOverridden} overridden`);
        if (module.degraded?.length) meta.push(`${module.degraded.length} child fallback`);
        if (module.conflictsLost?.length) meta.push(`${module.conflictsLost.length} ignored`);
        if (module.conflictsWon?.length) meta.push(`${module.conflictsWon.length} overrides`);
        if (module.plannedLost?.length) meta.push(`${module.plannedLost.length} planned ignored`);
        if (module.plannedWon?.length) meta.push(`${module.plannedWon.length} planned wins`);
        if (module.skipReason && module.skipReason !== 'skip_mount') {
            meta.push(module.skipReason === 'policy_disabled' ? 'skipped by policy' : `skipped: ${esc(module.skipReason)}`);
        }
        if (module.errors?.length) meta.push('mount error');
        if (!module.existsInModulesDir) meta.push('not linked');

        const skipMount = module.skipMount || module.skipReason === 'skip_mount';
        let actions;
        if (module.removePending) {
            actions = `<button class="small-btn ok restore-module" data-module="${id}">Restore</button>`;
        } else if (module.hasUpdate) {
            actions = `<button class="small-btn soft info-module" data-module="${id}">Details</button>`;
        } else {
            const enableLabel = skipMount ? 'Enable' : 'Resume';
            actions = `
                <button class="small-btn soft info-module" data-module="${id}">Details</button>
                <button class="small-btn danger uninstall-module" data-module="${id}">Remove</button>
                <button class="small-btn ${module.enabled ? 'warn' : 'primary'} toggle-module" data-module="${id}" data-action="${module.enabled ? 'disable' : 'enable'}">${module.enabled ? 'Pause' : enableLabel}</button>
            `;
        }

        return `
            <div class="module-row ${state.cls}">
                <span class="module-badge">${badge}</span>
                <div class="module-details">
                    <span class="module-name">${name}</span>
                    <span class="module-meta">${state.badge}<span class="module-meta-text">${meta.length ? meta.join(' | ') : ''}</span></span>
                </div>
                <div class="module-actions">${actions}</div>
            </div>
        `;
    }

    mountState(module) {
        let pill = 'Active';
        let pillIcon = 'active';
        let cls = 'ok';
        const skipMount = module.skipMount || module.skipReason === 'skip_mount';

        if (module.removePending) {
            pill = 'Removing';
            pillIcon = 'remove';
            cls = 'bad';
        } else if (module.hasUpdate) {
            pill = 'Updating';
            pillIcon = 'update';
            cls = 'warn';
        } else if (skipMount) {
            pill = 'Skip mount';
            pillIcon = 'paused';
            cls = 'muted';
        } else if (module.skipReason) {
            pill = 'Skipped';
            pillIcon = 'paused';
            cls = 'muted';
        } else if (!module.enabled) {
            pill = 'Paused';
            pillIcon = 'paused';
            cls = 'muted';
        } else if (module.mountState === 'partial') {
            pill = 'Partial';
            pillIcon = 'update';
            cls = 'warn';
        } else if (module.mountState === 'failed') {
            pill = 'Failed';
            pillIcon = 'remove';
            cls = 'bad';
        } else if (module.mountState === 'no overlay') {
            pill = 'No overlay';
            pillIcon = 'paused';
            cls = 'muted';
        }

        return {
            cls,
            badge: `<span class="module-state ${cls}" title="${pill}" aria-label="${pill}">${icon(pillIcon)}</span>`
        };
    }

    async loadModules() {
        if (this.loading) return;
        this.loading = true;
        try {
            const utils = this.app.utils;
            const rawModules = await utils.listModules({ includeSizes: true });
            const modules = rawModules.map(item => ({
                ...item,
                conflictsLost: [],
                conflictsWon: [],
                plannedLost: [],
                plannedWon: [],
                skipReason: '',
                mountState: undefined,
                filesTotal: undefined,
                filesLive: undefined,
                filesOverridden: 0,
                filesMissing: undefined,
                fileResults: [],
                errors: [],
                partitions: [],
                degraded: []
            }));
            if (!modules.length && !(await utils.isImageMounted())) {
                this.modules = [];
                return;
            }

            this.mountResult = await utils.readMountResult();

            const plan = this.mountResult?.plan || {};
            (plan.skipped || []).forEach(item => {
                if (!item?.id || !utils.validModuleId(item.id)) return;
                const found = modules.find(module => module.id === item.id);
                if (found) {
                    found.skipReason = item.reason || 'skipped';
                } else {
                    modules.push({
                        id: item.id,
                        name: item.id,
                        enabled: false,
                        hasUpdate: false,
                        removePending: false,
                        existsInModulesDir: false,
                        sizeFormatted: '-',
                        conflictsLost: [],
                        conflictsWon: [],
                        plannedLost: [],
                        plannedWon: [],
                        skipReason: item.reason || 'skipped',
                        mountState: 'skipped',
                        filesTotal: undefined,
                        filesLive: undefined,
                        filesOverridden: 0,
                        filesMissing: undefined,
                        fileResults: [],
                        errors: [],
                        partitions: [],
                        degraded: []
                    });
                }
            });
            this.policy = await utils.loadPolicy();
            const partitionOrders = {};
            Object.entries(plan.partitions || {}).forEach(([name, partition]) => {
                (partition.lowerdir_order || []).forEach((id, index) => {
                    if (!utils.validModuleId(id)) return;
                    if (!partitionOrders[id]) partitionOrders[id] = {};
                    partitionOrders[id][name] = index + 1;
                });
            });
            modules.forEach(module => {
                module.partitionOrder = partitionOrders[module.id] || {};
                module.priority = this.policy.order_mode === 'manual'
                    ? (this.policy.module_priorities[module.id] || null)
                    : null;
                module.policySkipped = this.policy.disabled_modules.includes(module.id);
            });

            Object.values(plan.partitions || {}).forEach(partition => {
                (partition.conflicts || []).forEach(conflict => {
                    modules.forEach(module => {
                        if (conflict.ignored && conflict.ignored.includes(module.id)) module.plannedLost.push(conflict);
                        if (conflict.winner === module.id && (conflict.ignored || []).length) module.plannedWon.push(conflict);
                    });
                });
            });

            const degraded = [];
            const addDegraded = item => {
                if (!item?.path || degraded.some(existing => existing.path === item.path && existing.error === item.error)) return;
                degraded.push({ path: item.path, error: item.error || '' });
            };

            const data = await utils.inspectRaw();
            if (data) {
                modules.forEach(module => {
                    const found = (data.modules || []).find(item => item.id === module.id);
                    if (found) {
                        module.mountState = found.state;
                        module.filesTotal = found.files_total;
                        module.filesLive = found.files_live;
                        module.filesOverridden = found.files_overridden || 0;
                        module.filesMissing = found.files_missing;
                        module.fileResults = found.file_results || [];
                        module.partitions = found.partitions || [];
                    }
                    (data.conflicts || []).forEach(conflict => {
                        if (conflict.ignored && conflict.ignored.includes(module.id)) module.conflictsLost.push(conflict);
                        if (conflict.winner === module.id) module.conflictsWon.push(conflict);
                    });
                });
                (data.partition_states || []).forEach(partition => {
                    (partition.degraded || []).forEach(addDegraded);
                    (partition.failed_modules || []).forEach(failed => {
                        modules.forEach(module => {
                            if (failed.id === module.id && failed.error && !module.errors.includes(failed.error)) {
                                module.errors.push(failed.error);
                            }
                        });
                    });
                });
            }

            Object.values(this.mountResult?.partitions || {}).forEach(partition => {
                (partition.degraded || []).forEach(addDegraded);
                (partition.failed_modules || []).forEach(failed => {
                    modules.forEach(module => {
                        if (failed.id === module.id && failed.error && !module.errors.includes(failed.error)) {
                            module.errors.push(failed.error);
                        }
                    });
                });
            });
            modules.forEach(module => {
                module.degraded = degraded.filter(item =>
                    module.partitions.some(part =>
                        part === item.path || part.startsWith(`${item.path}/`) || item.path.startsWith(`${part}/`)
                    )
                );
            });

            this.modules = modules;
        } catch (error) {
            this.modules = [];
        } finally {
            this.loading = false;
        }
    }

    filtered() {
        if (!this.filter) return this.modules;
        const query = this.filter.toLowerCase();
        return this.modules.filter(module =>
            module.id.toLowerCase().includes(query) || (module.name || '').toLowerCase().includes(query)
        );
    }

    async bindEvents() {
        document.getElementById('module-search')?.addEventListener('input', event => {
            this.filter = event.target.value;
            this.refreshRows();
        });
        const list = document.getElementById('modules-content');
        if (list) list.onclick = event => this.handleAction(event);
    }

    async handleAction(event) {
        const toggle = event.target.closest('.toggle-module');
        const remove = event.target.closest('.uninstall-module');
        const restore = event.target.closest('.restore-module');
        const info = event.target.closest('.info-module');

        if (toggle) {
            await this.toggle(toggle.dataset.module, toggle.dataset.action === 'enable');
        } else if (remove) {
            const id = remove.dataset.module;
            const module = this.modules.find(item => item.id === id);
            const ok = await this.app.utils.confirmAction(
                'Remove this module?',
                `<strong>${this.app.utils.escapeHTML(module?.name || id)}</strong> will be queued for removal on the next reboot.`,
                'Remove'
            );
            if (ok) await this.setRemoval(id, true);
        } else if (restore) {
            await this.setRemoval(restore.dataset.module, false);
        } else if (info) {
            await this.showInfo(this.modules.find(item => item.id === info.dataset.module));
        }
    }

    conflictLines(list, isLost) {
        const esc = this.app.utils.escapeHTML;
        const seen = new Set();
        return list.map(conflict => {
            const fileName = conflict.file.split('/').pop();
            const signature = `${fileName}-${isLost ? conflict.winner : (conflict.ignored || []).join(',')}`;
            if (seen.has(signature)) return '';
            seen.add(signature);
            const reason = isLost
                ? `Ignored because ${esc(conflict.winner)} wins`
                : `Overrides ${esc((conflict.ignored || []).join(', '))}`;
            return `<div class="info-row"><span>${esc(fileName)}</span><b class="${isLost ? 'bad' : 'warn'}">${reason}</b></div>`;
        }).join('');
    }

    fileLines(module) {
        const esc = this.app.utils.escapeHTML;
        return (module.fileResults || []).map(item => {
            const cls = item.status === 'live' ? 'ok' : item.status === 'overridden' ? 'warn' : 'bad';
            return `<div class="info-row file-row"><span class="file-path"><span class="file-source">${esc(item.source)}</span><span class="file-arrow"> -&gt; </span><span class="file-target">${esc(item.target)}</span></span><b class="file-state ${cls}">${esc(item.status)}</b></div>`;
        }).join('');
    }

    async showInfo(module) {
        if (!module) return;
        const esc = this.app.utils.escapeHTML;
        const partitions = module.partitions?.length
            ? [...new Set(module.partitions)].map(part => esc(part)).join(', ')
            : 'None reported';
        const state = module.mountState || 'unknown';
        const fileStatus = module.filesLive !== undefined
            ? `${module.filesLive}/${module.filesTotal} live, ${module.filesOverridden || 0} overridden`
            : 'Not available';
        const priorityText = module.priority
            ? `${module.priority} (lower number loads first)`
            : (this.policy.order_mode === 'manual' ? 'Auto order' : 'Auto by module name');
        const partitionOrder = Object.entries(module.partitionOrder || {})
            .map(([part, position]) => `/${part} #${position}`)
            .join(', ');

        let content = `
            <div class="info-row"><span>File status</span><b>${esc(fileStatus)}</b></div>
            <div class="info-row"><span>Mount state</span><b>${esc(state)}</b></div>
            <div class="info-row"><span>Priority</span><b>${esc(priorityText)}</b></div>
            ${partitionOrder ? `<div class="info-row"><span>Lowerdir order</span><b>${esc(partitionOrder)}</b></div>` : ''}
            <div class="info-row"><span>Size in metadata</span><b>${esc(module.sizeFormatted)}</b></div>
            <div class="info-row"><span>Partitions</span><b>${partitions}</b></div>
        `;

        const fileLines = this.fileLines(module);
        if (fileLines) {
            content += `<div class="info-title">Live file check</div>${fileLines}`;
        }

        if (module.degraded?.length) {
            content += `<div class="info-title warn">Child mount fallbacks</div>${module.degraded.map(item => `<div class="info-row file-row"><span class="file-path">${esc(item.path)}</span><b class="file-state warn">${esc(item.error || 'bind mount used')}</b></div>`).join('')}`;
        }
        if (module.errors?.length) {
            content += `<div class="info-title bad">Mount errors</div>${module.errors.map(error => `<div class="info-row file-row"><span class="file-path">${esc(error)}</span></div>`).join('')}`;
        }
        if (module.skipMount || module.skipReason === 'skip_mount') {
            content += `<div class="info-title warn">Skip mount</div><div class="info-row file-row"><span class="file-path">This module has skip_mount. Overlay files are not mounted by OverlayFSx. Enable only if you know it is safe.</span></div>`;
        } else if (module.skipReason) {
            const reason = module.skipReason === 'policy_disabled'
                ? 'Skipped by mount policy. Inspect does not treat skipped modules as mount errors.'
                : esc(module.skipReason);
            content += `<div class="info-title">Skipped at boot</div><div class="info-row file-row"><span class="file-path">${reason}</span></div>`;
        }
        if (module.plannedLost?.length) {
            content += `<div class="info-title warn">Planned ignored files</div>${this.conflictLines(module.plannedLost, true)}`;
        }
        if (module.plannedWon?.length) {
            content += `<div class="info-title warn">Planned winners</div>${this.conflictLines(module.plannedWon, false)}`;
        }
        if (module.conflictsLost?.length) {
            content += `<div class="info-title bad">Some files are ignored</div>${this.conflictLines(module.conflictsLost, true)}`;
        }
        if (module.conflictsWon?.length) {
            content += `<div class="info-title warn">This module overrides others</div>${this.conflictLines(module.conflictsWon, false)}`;
        }

        await this.app.utils.showModal(esc(module.name || module.id), content, [
            { text: 'Done', type: 'primary', result: 'close' }
        ]);
    }

    refreshRows() {
        const list = document.getElementById('modules-content');
        if (list) list.innerHTML = this.rows(this.filtered());
    }

    async toggle(id, enable) {
        try {
            if (!this.app.utils.validModuleId(id)) throw new Error('Invalid module ID');
            const module = this.modules.find(item => item.id === id);
            const name = module?.name || id;
            const skipMount = !!(module?.skipMount || module?.skipReason === 'skip_mount');
            if (enable && skipMount) {
                const esc = this.app.utils.escapeHTML;
                const ok = await this.app.utils.showModal('Enable this module?', `
                    <div class="warn-box">
                        <div class="warn-title">This module uses skip_mount</div>
                        <div class="warn-text">"${esc(name)}" is marked to skip overlay mounting. It may be a handler or tool module, or it may not be meant to mount files.</div>
                        <div class="warn-text">Enabling it can change boot behavior. Continue only if you know this module is safe for your setup.</div>
                    </div>
                `, [
                    { text: 'Cancel', type: 'secondary', result: false },
                    { text: 'Enable anyway', type: 'danger', result: true }
                ]);
                if (!ok) return;
            }
            await this.app.utils.execCommand(
                enable
                    ? `rm -f "${CONFIG.MODULES_DIR}/${id}/disable" "${CONFIG.MODULES_DIR}/${id}/skip_mount"`
                    : `touch "${CONFIG.MODULES_DIR}/${id}/disable"`
            );
            this.app.utils.logToFile(
                enable
                    ? `Module enabled: ${id} (${name})${skipMount ? ' (removed skip_mount)' : ''}`
                    : `Module paused: ${id} (${name})`,
                enable ? 'INFO' : 'WARN'
            );
            this.app.utils.showToast(`${name} ${enable ? 'enabled' : 'paused'}`, enable ? 'success' : 'warning', 3000, false);
            await this.update();
        } catch (error) {
            this.app.utils.logToFile(`Toggle failure: ${error.message}`, 'ERROR');
            this.app.utils.showToast(error.message, 'error');
        }
    }

    async setRemoval(id, remove) {
        try {
            if (!this.app.utils.validModuleId(id)) throw new Error('Invalid module ID');
            const module = this.modules.find(item => item.id === id);
            const name = module?.name || id;
            await this.app.utils.execCommand(
                remove ? `touch "${CONFIG.MODULES_DIR}/${id}/remove"` : `rm -f "${CONFIG.MODULES_DIR}/${id}/remove"`
            );
            this.app.utils.logToFile(
                remove
                    ? `Module queued for removal: ${id} (${name})`
                    : `Module restored from removal: ${id} (${name})`,
                remove ? 'WARN' : 'INFO'
            );
            this.app.utils.showToast(remove ? `${name} queued for removal` : `${name} restored`, remove ? 'error' : 'success', 3000, false);
            await this.update();
        } catch (error) {
            this.app.utils.logToFile(`Removal toggle failure: ${error.message}`, 'ERROR');
            this.app.utils.showToast(error.message, 'error');
        }
    }

    async update() {
        await this.loadModules();
        this.refreshRows();
    }
}
