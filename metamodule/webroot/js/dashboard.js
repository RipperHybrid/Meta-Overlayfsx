export class DashboardPage {
    constructor(app) {
        this.app = app;
        this.data = {
            device: { model: '-', android: '-' },
            ksu: { name: '', short: '-', full: '-' },
            stats: { total: 0, active: 0, partial: 0, failed: 0 },
            mount: { status: 'OK', failedPartitions: [] },
            pending: { coreUpdatePending: false, optimizeScheduled: false },
            partitions: [],
            usage: {
                used: 0, total: 0, free: 0, percent: 0, mounted: false, exists: false,
                usedFormatted: '0 B', totalFormatted: '0 B', freeFormatted: '0 B'
            }
        };
    }

    async render() {
        await this.loadData();
        return this.buildHTML();
    }

    formatKsu(raw) {
        if (!raw || raw === '-' || raw === 'N/A') return { short: '-', full: raw || '-' };
        const clean = raw.split('(')[0].trim().replace(/-g[0-9a-fA-F]+.*$/, '');
        return { short: clean || raw, full: raw };
    }

    buildHTML() {
        const { usage, stats, device, ksu, partitions, mount, pending } = this.data;
        const esc = this.app.utils.escapeHTML;
        const managerName = esc(ksu.name);
        const percent = Math.max(0, Math.min(100, usage.percent || 0));
        const hasIssue = stats.partial > 0 || stats.failed > 0 || mount.status === 'Partial' || mount.status === 'Failed';
        const failed = mount.failedPartitions.length
            ? ` Failed partitions: ${esc(mount.failedPartitions.join(', '))}.`
            : '';
        const pendingNote = pending.coreUpdatePending && pending.optimizeScheduled
            ? ' A new OverlayFSx update and storage compaction will apply on the next boot.'
            : (pending.coreUpdatePending
                ? ' A new OverlayFSx update is ready. Reboot to apply it.'
                : (pending.optimizeScheduled ? ' Storage compaction will run on the next boot.' : ''));

        let state;
        if (!usage.exists) {
            state = { cls: 'bad', title: 'Image not found', text: 'Open Settings to check the image path.' + failed + pendingNote };
        } else if (!usage.mounted) {
            state = { cls: 'warn', title: 'Waiting for mount', text: 'The image exists but is not mounted yet.' + failed + pendingNote };
        } else if (hasIssue) {
            state = { cls: 'warn', title: 'Some files are not live', text: 'Check module details for the exact files and errors.' + failed + pendingNote };
        } else if (pending.coreUpdatePending && pending.optimizeScheduled) {
            state = { cls: 'warn', title: 'Update pending reboot', text: 'A new OverlayFSx update and storage compaction will apply on the next boot.' };
        } else if (pending.coreUpdatePending) {
            state = { cls: 'warn', title: 'Update pending reboot', text: 'A new OverlayFSx update is ready. Reboot to apply it.' };
        } else if (pending.optimizeScheduled) {
            state = { cls: 'warn', title: 'Compaction scheduled', text: 'Storage compaction will run on the next boot. Reboot to apply.' };
        } else {
            state = { cls: 'ok', title: 'Everything is ready', text: 'Your module image is mounted and active.' };
        }

        const hasPending = pending.coreUpdatePending || pending.optimizeScheduled;
        const chip = !usage.mounted
            ? (usage.exists ? 'Not mounted' : 'Missing image')
            : (hasIssue ? esc(mount.status) : (hasPending ? 'Reboot needed' : 'Mounted'));

        const partitionLines = partitions.length
            ? partitions.map(partition => {
                const ratio = usage.total ? (partition.bytes / usage.total) * 100 : 0;
                return `
                    <div class="partition-row">
                        <span class="partition-name">${esc(partition.name)}</span>
                        <span class="partition-track"><span style="width:${ratio}%"></span></span>
                        <b>${esc(this.app.utils.formatBytes(partition.bytes))}</b>
                    </div>
                `;
            }).join('')
            : '<div class="empty-note">No partition data yet.</div>';

        return `
        <div class="page">
            <section class="hero-card ${state.cls}">
                <span class="hero-kicker">Current status</span>
                <h2 class="hero-title">${state.title}</h2>
                <p class="hero-copy">${state.text}</p>
                <span class="status-chip ${state.cls}">${chip}</span>
            </section>

            <div class="tile-grid">
                <div class="stat-tile">
                    <span class="stat-label">Overlay modules</span>
                    <b class="stat-value ok" data-count="${stats.active}">0</b>
                </div>
                <div class="stat-tile">
                    <span class="stat-label">Partial modules</span>
                    <b class="stat-value warn" data-count="${stats.partial}">0</b>
                </div>
                <div class="stat-tile">
                    <span class="stat-label">Failed modules</span>
                    <b class="stat-value bad" data-count="${stats.failed}">0</b>
                </div>
                <div class="stat-tile">
                    <span class="stat-label">Stored modules</span>
                    <b class="stat-value" data-count="${stats.total}">0</b>
                </div>
            </div>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Storage</div>
                        <div class="section-note">Image size ${esc(usage.totalFormatted)}</div>
                    </div>
                    <b class="section-value">${percent}%</b>
                </div>
                <div class="progress-track"><span style="width:${percent}%"></span></div>
                <div class="progress-legend">
                    <span>${esc(usage.usedFormatted)} used</span>
                    <span>${esc(usage.freeFormatted)} free</span>
                </div>
                <div class="button-row">
                    <button class="primary-btn" id="btn-view-modules">Manage modules</button>
                </div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Partition use</div>
                        <div class="section-note">Space reported by the mounted image</div>
                    </div>
                </div>
                <div class="section-body partition-list">${partitionLines}</div>
            </section>

            <section class="section-card">
                <div class="section-head">
                    <div>
                        <div class="section-title">Device</div>
                        <div class="section-note">Details from Android${managerName ? ` and ${managerName}` : ''}</div>
                    </div>
                </div>
                <div class="section-body identity-list">
                    <div class="identity-row"><span>Model</span><b>${esc(device.model)}</b></div>
                    <div class="identity-row"><span>Android</span><b>${esc(device.android)}</b></div>
                    <div class="identity-row">
                        <span>${managerName || 'Root manager'} version</span>
                        <b class="link-button" id="btn-ksu-info" role="button">${esc(ksu.short)}</b>
                    </div>
                </div>
            </section>
        </div>
        `;
    }

    formatStatus(status) {
        const value = String(status || '').toLowerCase();
        if (value === 'ok') return 'OK';
        if (value === 'partial') return 'Partial';
        if (value === 'failed') return 'Failed';
        return String(status || 'Unknown');
    }

    async loadMountState() {
        const state = { status: 'OK', active: null, partial: 0, failed: 0, failedPartitions: [] };
        const mountResult = await this.app.utils.readMountResult();
        if (mountResult?.status) {
            state.status = this.formatStatus(mountResult.status);
            Object.entries(mountResult.partitions || {}).forEach(([name, partition]) => {
                if (partition.status === 'failed' || partition.status === 'partial') state.failedPartitions.push(`/${name}`);
            });
        }

        const data = await this.app.utils.inspectRaw();
        if (!data) return state;
        state.active = data.stats?.active ?? null;
        state.partial = data.stats?.partial || 0;
        state.failed = data.stats?.failed || 0;
        if (data.mount_status) {
            state.status = this.formatStatus(data.mount_status);
        }
        (data.partition_states || []).forEach(partition => {
            if ((partition.status === 'failed' || partition.status === 'partial') && !state.failedPartitions.includes(`/${partition.name}`)) {
                state.failedPartitions.push(`/${partition.name}`);
            }
        });
        return state;
    }

    async loadData() {
        try {
            const utils = this.app.utils;
            const props = await utils.execCommand(
                `getprop ro.product.model; echo "|||"; getprop ro.build.version.release`
            );
            const [model, android] = props.split('|||').map(value => value.trim());
            const manager = await utils.detectManager();
            const modules = await utils.listModules().catch(() => []);
            const mountState = await this.loadMountState();

            this.data.device = { model: model || '-', android: android || '-' };
            this.data.ksu = { name: manager.name, ...this.formatKsu(manager.version) };
            this.data.stats = {
                total: modules.length,
                active: mountState.active ?? modules.filter(item => item.enabled && !item.removePending).length,
                partial: mountState.partial,
                failed: mountState.failed
            };
            this.data.mount = {
                status: mountState.status,
                failedPartitions: mountState.failedPartitions
            };
            this.data.pending = await utils.getPendingFlags();
            this.data.usage = await utils.getStorageUsage(CONFIG.IMG_FILE, CONFIG.MNT_DIR);
            this.data.partitions = [];

            if (this.data.usage.mounted) {
                const command = `
                    for p in system vendor product system_ext odm oem; do
                        sz=0
                        for d in "${CONFIG.MNT_DIR}"/*/"$p"; do
                            if [ -d "$d" ]; then
                                k=$(du -sk "$d" 2>/dev/null | awk '{print $1}')
                                if [ -n "$k" ]; then sz=$((sz + k)); fi
                            fi
                        done
                        if [ "$sz" -gt 0 ]; then echo "$p|$sz"; fi
                    done
                `;
                const output = await utils.execCommand(command);
                if (output) {
                    output.trim().split('\n').forEach(line => {
                        const parts = line.split('|');
                        if (parts.length === 2) {
                            const bytes = (parseInt(parts[1].trim()) || 0) * 1024;
                            if (bytes > 0) this.data.partitions.push({ name: parts[0].trim(), bytes });
                        }
                    });
                }
            }
        } catch (error) {}
    }

    animateCounts() {
        document.querySelectorAll('#page-content [data-count]').forEach(element => {
            const target = Number(element.dataset.count) || 0;
            if (target === 0) { element.textContent = '0'; return; }
            const start = performance.now();
            const step = now => {
                const progress = Math.min(1, (now - start) / 620);
                const eased = 1 - Math.pow(1 - progress, 3);
                element.textContent = String(Math.round(target * eased));
                if (progress < 1) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        });
    }

    showKsu() {
        const full = this.data.ksu.full;
        if (!full || full === '-' || full === 'N/A') return;
        const content = `<div class="identity-row"><span>Version</span><b>${this.app.utils.escapeHTML(full)}</b></div>`;
        this.app.utils.showModal(`${this.data.ksu.name || 'Root manager'} version`, content, [
            { text: 'Done', type: 'primary', result: 'close' }
        ]);
    }

    async bindEvents() {
        document.getElementById('btn-view-modules')?.addEventListener('click', () => this.app.showPage('modules'));
        document.getElementById('btn-ksu-info')?.addEventListener('click', () => this.showKsu());
        this.animateCounts();
    }

    async update() {
        await this.loadData();
        const content = document.getElementById('page-content');
        if (content) content.innerHTML = this.buildHTML();
        await this.bindEvents();
    }
}
