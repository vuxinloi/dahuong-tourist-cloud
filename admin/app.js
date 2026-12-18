// Khi đẩy lên Vercel sau này, chỉ cần thay đường dẫn Backend Cloud vào dòng dưới
const API_BASE =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? 'http://localhost:3000'
        : 'https://YOUR-CLOUD-BACKEND.onrender.com';

let currentTab = 'dashboard';
let currentBookingStatus = 'all';
let currentPeopleSub = 'customers';
let toursCache = [];
let bookingsCache = [];
let guidesCache = [];
let revenueChartInstance = null;
let statusChartInstance = null;

// ================= TIỆN ÍCH =================
function getToken() {
    return localStorage.getItem('dh_admin_token') || '';
}

function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 2800);
}

function fmtMoney(val) {
    return Number(val || 0).toLocaleString('vi-VN') + ' đ';
}

function fmtDate(raw) {
    if (!raw) return '—';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw).slice(0, 10);
    return d.toLocaleDateString('vi-VN');
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function statusBadge(status) {
    const map = {
        pending: ['Chờ xác nhận', 'badge-pending'],
        confirmed: ['Đã xác nhận', 'badge-confirmed'],
        completed: ['Hoàn thành', 'badge-completed'],
        cancelled: ['Đã hủy', 'badge-cancelled'],
        active: ['Đang mở bán', 'badge-active'],
        inactive: ['Tạm ẩn', 'badge-inactive'],
        open: ['Đang mở', 'badge-open'],
        full: ['Hết chỗ', 'badge-full'],
        closed: ['Đã đóng', 'badge-closed'],
        paid: ['Đã thanh toán', 'badge-paid'],
        unpaid: ['Chưa TT', 'badge-unpaid'],
        refunded: ['Đã hoàn tiền', 'badge-refunded'],
        available: ['Sẵn sàng', 'badge-available'],
        busy: ['Đang dẫn tour', 'badge-busy']
    };
    const [label, cls] = map[status] || [status || '—', 'badge-unpaid'];
    return `<span class="badge ${cls}">${label}</span>`;
}

async function apiFetch(path, options = {}) {
    const res = await fetch(API_BASE + path, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + getToken(),
            ...(options.headers || {})
        }
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
        localStorage.removeItem('dh_admin_token');
        document.getElementById('loginOverlay').style.display = 'flex';
        throw new Error(data.message || 'Phiên đăng nhập hết hạn!');
    }
    if (!res.ok) throw new Error(data.message || 'Có lỗi xảy ra!');
    return data;
}

function openModal(id) {
    document.getElementById(id).classList.add('open');
}
function closeModal(id) {
    document.getElementById(id).classList.remove('open');
}

// ================= ĐĂNG NHẬP & KHỞI TẠO =================
document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const identifier = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    try {
        const res = await fetch(API_BASE + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Đăng nhập thất bại!');
        if (data.user?.role !== 'admin') {
            throw new Error('Tài khoản này không có quyền Quản trị viên!');
        }
        localStorage.setItem('dh_admin_token', data.token);
        localStorage.setItem('dh_admin_name', data.user.full_name || 'Admin');
        document.getElementById('adminDisplayName').textContent = data.user.full_name || 'Admin';
        document.getElementById('loginOverlay').style.display = 'none';
        showToast('Đăng nhập quản trị thành công!');
        loadCurrentTab();
    } catch (err) {
        showToast(err.message);
    }
});

document.getElementById('btnLogout').addEventListener('click', () => {
    localStorage.removeItem('dh_admin_token');
    document.getElementById('loginOverlay').style.display = 'flex';
});

// Chuyển Tab
const tabTitles = {
    dashboard: 'Tổng quan & Thống kê báo cáo',
    tours: 'Quản lý Tour du lịch',
    bookings: 'Quản lý Đơn đặt tour & Phân công HDV',
    people: 'Quản lý Khách hàng & Hướng dẫn viên'
};

function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll('.nav-item').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.section').forEach((sec) => {
        sec.classList.toggle('active', sec.id === 'tab-' + tab);
    });
    document.getElementById('pageTitle').textContent = tabTitles[tab] || '';
    loadCurrentTab();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
document.getElementById('btnRefresh').addEventListener('click', () => loadCurrentTab());

function loadCurrentTab() {
    if (currentTab === 'dashboard') loadDashboard();
    if (currentTab === 'tours') loadTours();
    if (currentTab === 'bookings') loadBookings();
    if (currentTab === 'people') {
        if (currentPeopleSub === 'customers') loadCustomers();
        else loadGuides();
    }
}

// ================= MÀN 07: DASHBOARD =================
async function loadDashboard() {
    try {
        const data = await apiFetch('/api/admin/dashboard');
        const k = data.kpi;
        document.getElementById('kpiRevenue').textContent = fmtMoney(k.total_revenue);
        document.getElementById('kpiBookings').textContent = k.total_bookings;
        document.getElementById('kpiPendingSub').textContent = `${k.pending_bookings} đơn chờ xác nhận`;
        document.getElementById('kpiCustomers').textContent = k.total_customers;
        document.getElementById('kpiGuidesSub').textContent = `${k.total_guides} hướng dẫn viên`;
        document.getElementById('kpiTours').textContent = `${k.active_tours}/${k.total_tours}`;

        const badge = document.getElementById('pendingBadge');
        badge.textContent = k.pending_bookings;
        badge.style.display = k.pending_bookings > 0 ? 'inline-block' : 'none';

        // Biểu đồ doanh thu theo tháng
        const revCtx = document.getElementById('revenueChart').getContext('2d');
        if (revenueChartInstance) revenueChartInstance.destroy();
        revenueChartInstance = new Chart(revCtx, {
            type: 'bar',
            data: {
                labels: data.monthly_revenue.map((m) => 'Tháng ' + m.month_label),
                datasets: [{
                    label: 'Doanh thu (VNĐ)',
                    data: data.monthly_revenue.map((m) => Number(m.revenue)),
                    backgroundColor: '#1B5E20',
                    borderRadius: 6
                }]
            },
            options: {
                responsive: true,
                plugins: { legend: { display: false } },
                scales: { y: { beginAtZero: true } }
            }
        });

        // Biểu đồ tỷ lệ trạng thái đơn
        const stCtx = document.getElementById('statusChart').getContext('2d');
        if (statusChartInstance) statusChartInstance.destroy();
        statusChartInstance = new Chart(stCtx, {
            type: 'doughnut',
            data: {
                labels: ['Chờ xác nhận', 'Đã xác nhận', 'Hoàn thành', 'Đã hủy'],
                datasets: [{
                    data: [k.pending_bookings, k.confirmed_bookings, k.completed_bookings, k.cancelled_bookings],
                    backgroundColor: ['#FB8C00', '#2E7D32', '#1976D2', '#E53935']
                }]
            },
            options: { responsive: true, plugins: { legend: { position: 'bottom' } } }
        });

        // Bảng đơn mới nhất
        document.getElementById('recentBookingsBody').innerHTML = data.recent_bookings.length
            ? data.recent_bookings.map((b) => `
                <tr>
                    <td><strong>${escapeHtml(b.booking_code)}</strong></td>
                    <td>${escapeHtml(b.customer_name)}<br><small style="color:#64746B">${escapeHtml(b.customer_phone)}</small></td>
                    <td>${escapeHtml(b.tour_name)}</td>
                    <td style="color:#C62828; font-weight:700;">${fmtMoney(b.total_price)}</td>
                    <td>${statusBadge(b.status)}</td>
                </tr>`).join('')
            : '<tr><td colspan="5" style="text-align:center;color:#64746B;">Chưa có đơn đặt tour nào</td></tr>';

        // Top tour
        document.getElementById('topToursBody').innerHTML = data.top_tours.map((t) => `
            <tr>
                <td><strong>${escapeHtml(t.name)}</strong></td>
                <td>${t.booking_count}</td>
                <td>${t.total_guests}</td>
                <td style="font-weight:700; color:#1B5E20;">${fmtMoney(t.revenue)}</td>
            </tr>`).join('');
    } catch (err) {
        showToast(err.message);
    }
}

// Xuất CSV danh sách đơn (mở chuẩn tiếng Việt trên Excel)
document.getElementById('btnExportCsv').addEventListener('click', async () => {
    try {
        const list = await apiFetch('/api/admin/bookings');
        const header = ['Ma don', 'Khach hang', 'SDT', 'Tour', 'Ngay khoi hanh', 'Nguoi lon', 'Tre em', 'Tong tien', 'Thanh toan', 'Trang thai', 'HDV'];
        const rows = list.map((b) => [
            b.booking_code, b.customer_name, b.customer_phone, b.tour_name,
            fmtDate(b.start_date), b.adult_count, b.child_count, b.total_price,
            b.payment_status || '', b.status, b.guide_name || ''
        ].map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','));

        const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `BaoCao_DonTour_DaHuong_${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Đã xuất báo cáo CSV!');
    } catch (err) {
        showToast(err.message);
    }
});

// ================= MÀN 08: QUẢN LÝ TOUR =================
async function loadTours() {
    try {
        const search = encodeURIComponent(document.getElementById('tourSearch').value.trim());
        const status = document.getElementById('tourStatusFilter').value;
        toursCache = await apiFetch(`/api/admin/tours?search=${search}&status=${status}`);

        document.getElementById('toursTableBody').innerHTML = toursCache.length
            ? toursCache.map((t) => `
                <tr>
                    <td><img class="thumb" src="${escapeHtml(t.thumbnail_url || '')}" onerror="this.style.opacity=0.2" /></td>
                    <td>
                        <strong>${escapeHtml(t.name)}</strong><br>
                        <small style="color:#64746B">${escapeHtml(t.destination)}</small>
                    </td>
                    <td>${t.duration_days} ngày</td>
                    <td>
                        <strong style="color:#C62828">${fmtMoney(t.price_adult)}</strong><br>
                        <small style="color:#64746B">TE: ${fmtMoney(t.price_child)}</small>
                    </td>
                    <td>${t.open_schedules_count || 0} lịch (${t.total_open_slots || 0} chỗ)</td>
                    <td>${statusBadge(t.status)}</td>
                    <td style="white-space:nowrap;">
                        <button class="btn btn-sm btn-outline" onclick="openScheduleModal(${t.id}, '${escapeHtml(t.name).replace(/'/g, "\\'")}')">Lịch đi</button>
                        <button class="btn btn-sm btn-light" onclick="openEditTour(${t.id})">Sửa</button>
                        <button class="btn btn-sm btn-danger-soft" onclick="toggleTourStatus(${t.id}, '${t.status}')">
                            ${t.status === 'active' ? 'Ẩn' : 'Mở'}
                        </button>
                    </td>
                </tr>`).join('')
            : '<tr><td colspan="7" style="text-align:center;color:#64746B;">Không tìm thấy tour nào</td></tr>';
    } catch (err) {
        showToast(err.message);
    }
}

document.getElementById('tourSearch').addEventListener('input', () => loadTours());
document.getElementById('tourStatusFilter').addEventListener('change', () => loadTours());

document.getElementById('btnAddTour').addEventListener('click', () => {
    document.getElementById('tourForm').reset();
    document.getElementById('tourId').value = '';
    document.getElementById('tourModalTitle').textContent = 'Thêm tour du lịch mới';
    openModal('tourModal');
});

function openEditTour(id) {
    const t = toursCache.find((x) => x.id === id);
    if (!t) return;
    document.getElementById('tourId').value = t.id;
    document.getElementById('tourName').value = t.name || '';
    document.getElementById('tourDestination').value = t.destination || '';
    document.getElementById('tourDeparture').value = t.departure_location || 'TP. Thái Nguyên';
    document.getElementById('tourPriceAdult').value = t.price_adult || 0;
    document.getElementById('tourPriceChild').value = t.price_child || 0;
    document.getElementById('tourDuration').value = t.duration_days || 1;
    document.getElementById('tourMaxGuests').value = t.max_guests || 20;
    document.getElementById('tourStatus').value = t.status || 'active';
    document.getElementById('tourThumbnail').value = t.thumbnail_url || '';
    document.getElementById('tourDescription').value = t.description || '';
    document.getElementById('tourItinerary').value = t.itinerary || '';
    document.getElementById('tourModalTitle').textContent = 'Chỉnh sửa thông tin tour';
    openModal('tourModal');
}

document.getElementById('tourForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('tourId').value;
    const payload = {
        name: document.getElementById('tourName').value,
        destination: document.getElementById('tourDestination').value,
        departure_location: document.getElementById('tourDeparture').value,
        price_adult: document.getElementById('tourPriceAdult').value,
        price_child: document.getElementById('tourPriceChild').value,
        duration_days: document.getElementById('tourDuration').value,
        max_guests: document.getElementById('tourMaxGuests').value,
        status: document.getElementById('tourStatus').value,
        thumbnail_url: document.getElementById('tourThumbnail').value,
        description: document.getElementById('tourDescription').value,
        itinerary: document.getElementById('tourItinerary').value
    };
    try {
        await apiFetch(id ? `/api/admin/tours/${id}` : '/api/admin/tours', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify(payload)
        });
        closeModal('tourModal');
        showToast(id ? 'Đã cập nhật tour!' : 'Đã thêm tour mới!');
        loadTours();
    } catch (err) {
        showToast(err.message);
    }
});

async function toggleTourStatus(id, current) {
    try {
        const nextStatus = current === 'active' ? 'inactive' : 'active';
        await apiFetch(`/api/admin/tours/${id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus })
        });
        showToast('Đã đổi trạng thái tour!');
        loadTours();
    } catch (err) {
        showToast(err.message);
    }
}

// Quản lý lịch khởi hành của Tour
async function openScheduleModal(tourId, tourName) {
    document.getElementById('schedTourId').value = tourId;
    document.getElementById('scheduleModalTitle').textContent = 'Lịch khởi hành: ' + tourName;
    openModal('scheduleModal');
    await loadSchedules(tourId);
}

async function loadSchedules(tourId) {
    try {
        const list = await apiFetch(`/api/admin/tours/${tourId}/schedules`);
        document.getElementById('scheduleTableBody').innerHTML = list.length
            ? list.map((s) => `
                <tr>
                    <td>${fmtDate(s.start_date)}</td>
                    <td>${fmtDate(s.end_date)}</td>
                    <td><strong>${s.available_slots}</strong> chỗ</td>
                    <td>${statusBadge(s.status)}</td>
                    <td>
                        <button class="btn btn-sm btn-light" onclick="toggleScheduleStatus(${s.id}, '${s.status}', ${tourId})">
                            ${s.status === 'open' ? 'Đóng lịch' : 'Mở lại'}
                        </button>
                    </td>
                </tr>`).join('')
            : '<tr><td colspan="5" style="text-align:center;color:#64746B;">Chưa có lịch khởi hành nào</td></tr>';
    } catch (err) {
        showToast(err.message);
    }
}

document.getElementById('scheduleForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tourId = document.getElementById('schedTourId').value;
    try {
        await apiFetch(`/api/admin/tours/${tourId}/schedules`, {
            method: 'POST',
            body: JSON.stringify({
                start_date: document.getElementById('schedStartDate').value,
                end_date: document.getElementById('schedEndDate').value,
                available_slots: document.getElementById('schedSlots').value
            })
        });
        document.getElementById('scheduleForm').reset();
        document.getElementById('schedTourId').value = tourId;
        showToast('Đã thêm ngày khởi hành mới!');
        await loadSchedules(tourId);
        loadTours();
    } catch (err) {
        showToast(err.message);
    }
});

async function toggleScheduleStatus(scheduleId, current, tourId) {
    try {
        await apiFetch(`/api/admin/schedules/${scheduleId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: current === 'open' ? 'closed' : 'open' })
        });
        await loadSchedules(tourId);
        loadTours();
    } catch (err) {
        showToast(err.message);
    }
}

// ================= MÀN 09: ĐƠN ĐẶT TOUR & PHÂN CÔNG HDV =================
async function loadBookings() {
    try {
        const search = encodeURIComponent(document.getElementById('bookingSearch').value.trim());
        const [bookings, guides] = await Promise.all([
            apiFetch(`/api/admin/bookings?status=${currentBookingStatus}&search=${search}`),
            apiFetch('/api/admin/guides')
        ]);
        bookingsCache = bookings;
        guidesCache = guides;

        document.getElementById('bookingsTableBody').innerHTML = bookings.length
            ? bookings.map((b) => `
                <tr>
                    <td><strong>${escapeHtml(b.booking_code)}</strong><br><small style="color:#64746B">${fmtDate(b.created_at)}</small></td>
                    <td><strong>${escapeHtml(b.customer_name)}</strong><br><small style="color:#64746B">${escapeHtml(b.customer_phone)}</small></td>
                    <td>${escapeHtml(b.tour_name)}<br><small style="color:#1B5E20">Đi: ${fmtDate(b.start_date)}</small></td>
                    <td>${b.adult_count} NL${b.child_count > 0 ? `, ${b.child_count} TE` : ''}</td>
                    <td>
                        <strong style="color:#C62828">${fmtMoney(b.total_price)}</strong><br>
                        ${statusBadge(b.payment_status)}
                    </td>
                    <td>${b.guide_name ? `<strong>${escapeHtml(b.guide_name)}</strong>` : '<span style="color:#999">Chưa giao</span>'}</td>
                    <td>${statusBadge(b.status)}</td>
                    <td>
                        <button class="btn btn-sm btn-primary" onclick="openBookingModal(${b.id})">Xử lý / Giao HDV</button>
                    </td>
                </tr>`).join('')
            : '<tr><td colspan="8" style="text-align:center;color:#64746B;">Không có đơn đặt tour nào</td></tr>';
    } catch (err) {
        showToast(err.message);
    }
}

document.querySelectorAll('#bookingStatusChips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
        currentBookingStatus = chip.dataset.status;
        document.querySelectorAll('#bookingStatusChips .chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        loadBookings();
    });
});
document.getElementById('bookingSearch').addEventListener('input', () => loadBookings());

function openBookingModal(bookingId) {
    const b = bookingsCache.find((x) => x.id === bookingId);
    if (!b) return;
    document.getElementById('editBookingId').value = b.id;
    document.getElementById('bookingModalTitle').textContent = `Xử lý đơn ${b.booking_code}`;
    document.getElementById('bookingInfoBox').innerHTML = `
        <strong>Khách hàng:</strong> ${escapeHtml(b.customer_name)} (${escapeHtml(b.customer_phone)})<br>
        <strong>Tour:</strong> ${escapeHtml(b.tour_name)} (${fmtDate(b.start_date)})<br>
        <strong>Số lượng:</strong> ${b.adult_count} người lớn, ${b.child_count} trẻ em · <strong>${fmtMoney(b.total_price)}</strong><br>
        <strong>Ghi chú khách:</strong> ${escapeHtml(b.note || 'Không có')}
    `;
    document.getElementById('editBookingStatus').value = b.status;
    document.getElementById('editPaymentStatus').value = b.payment_status || 'unpaid';

    const selectGuide = document.getElementById('editBookingGuide');
    selectGuide.innerHTML = '<option value="">-- Chưa phân công --</option>' +
        guidesCache.map((g) => `<option value="${g.id}">${escapeHtml(g.full_name)} (${escapeHtml(g.phone)})</option>`).join('');
    selectGuide.value = b.guide_id || '';
    openModal('bookingModal');
}

document.getElementById('bookingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('editBookingId').value;
    try {
        await apiFetch(`/api/admin/bookings/${id}`, {
            method: 'PUT',
            body: JSON.stringify({
                status: document.getElementById('editBookingStatus').value,
                guide_id: document.getElementById('editBookingGuide').value || null,
                payment_status: document.getElementById('editPaymentStatus').value
            })
        });
        closeModal('bookingModal');
        showToast('Đã cập nhật đơn & phân công HDV!');
        loadBookings();
        loadDashboard();
    } catch (err) {
        showToast(err.message);
    }
});

// ================= MÀN 10: KHÁCH HÀNG & HƯỚNG DẪN VIÊN =================
document.querySelectorAll('#peopleSubTabs .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
        currentPeopleSub = chip.dataset.sub;
        document.querySelectorAll('#peopleSubTabs .chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');

        const isCustomers = currentPeopleSub === 'customers';
        document.getElementById('customersPane').style.display = isCustomers ? 'block' : 'none';
        document.getElementById('guidesPane').style.display = isCustomers ? 'none' : 'block';
        document.getElementById('customerSearch').style.display = isCustomers ? 'block' : 'none';
        document.getElementById('btnAddGuide').style.display = isCustomers ? 'none' : 'inline-flex';
        if (isCustomers) loadCustomers(); else loadGuides();
    });
});

document.getElementById('customerSearch').addEventListener('input', () => loadCustomers());

async function loadCustomers() {
    try {
        const search = encodeURIComponent(document.getElementById('customerSearch').value.trim());
        const list = await apiFetch(`/api/admin/customers?search=${search}`);
        document.getElementById('customersTableBody').innerHTML = list.length
            ? list.map((c) => `
                <tr>
                    <td>#${c.id}</td>
                    <td><strong>${escapeHtml(c.full_name)}</strong></td>
                    <td>${escapeHtml(c.email)}</td>
                    <td>${escapeHtml(c.phone)}</td>
                    <td>${c.total_bookings} đơn</td>
                    <td style="font-weight:700; color:#1B5E20;">${fmtMoney(c.total_spent)}</td>
                    <td>${fmtDate(c.created_at)}</td>
                </tr>`).join('')
            : '<tr><td colspan="7" style="text-align:center;color:#64746B;">Chưa có khách hàng nào</td></tr>';
    } catch (err) {
        showToast(err.message);
    }
}

async function loadGuides() {
    try {
        guidesCache = await apiFetch('/api/admin/guides');
        document.getElementById('guidesTableBody').innerHTML = guidesCache.length
            ? guidesCache.map((g) => `
                <tr>
                    <td>#${g.id}</td>
                    <td><strong>${escapeHtml(g.full_name)}</strong></td>
                    <td>${escapeHtml(g.phone)}<br><small style="color:#64746B">${escapeHtml(g.email)}</small></td>
                    <td>${escapeHtml(g.license_number || g.certificate_code || '—')}<br><small>${g.experience_years ?? 1} năm KN</small></td>
                    <td>${escapeHtml(g.languages || 'Tiếng Việt')}</td>
                    <td>${g.assigned_tours || 0} tour</td>
                    <td>${statusBadge(g.status || 'available')}</td>
                    <td>
                        <button class="btn btn-sm btn-light" onclick="openEditGuide(${g.id})">Sửa</button>
                    </td>
                </tr>`).join('')
            : '<tr><td colspan="8" style="text-align:center;color:#64746B;">Chưa có hướng dẫn viên nào</td></tr>';
    } catch (err) {
        showToast(err.message);
    }
}

document.getElementById('btnAddGuide').addEventListener('click', () => {
    document.getElementById('guideForm').reset();
    document.getElementById('guideId').value = '';
    document.getElementById('guideEmail').disabled = false;
    document.getElementById('guideModalTitle').textContent = 'Thêm hướng dẫn viên mới';
    openModal('guideModal');
});

function openEditGuide(id) {
    const g = guidesCache.find((x) => x.id === id);
    if (!g) return;
    document.getElementById('guideId').value = g.id;
    document.getElementById('guideFullName').value = g.full_name || '';
    document.getElementById('guideEmail').value = g.email || '';
    document.getElementById('guideEmail').disabled = true;
    document.getElementById('guidePhone').value = g.phone || '';
    document.getElementById('guideLicense').value = g.license_number || g.certificate_code || '';
    document.getElementById('guideExp').value = g.experience_years ?? 1;
    document.getElementById('guideLanguages').value = g.languages || 'Tiếng Việt';
    document.getElementById('guideStatus').value = g.status || 'available';
    document.getElementById('guideModalTitle').textContent = 'Cập nhật hướng dẫn viên';
    openModal('guideModal');
}

document.getElementById('guideForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('guideId').value;
    const payload = {
        full_name: document.getElementById('guideFullName').value,
        email: document.getElementById('guideEmail').value,
        phone: document.getElementById('guidePhone').value,
        license_number: document.getElementById('guideLicense').value,
        experience_years: document.getElementById('guideExp').value,
        languages: document.getElementById('guideLanguages').value,
        status: document.getElementById('guideStatus').value
    };
    try {
        await apiFetch(id ? `/api/admin/guides/${id}` : '/api/admin/guides', {
            method: id ? 'PUT' : 'POST',
            body: JSON.stringify(payload)
        });
        closeModal('guideModal');
        showToast(id ? 'Đã cập nhật HDV!' : 'Đã thêm hướng dẫn viên mới!');
        loadGuides();
    } catch (err) {
        showToast(err.message);
    }
});

// Tự kiểm tra phiên đăng nhập khi tải trang
if (getToken()) {
    document.getElementById('adminDisplayName').textContent = localStorage.getItem('dh_admin_name') || 'Admin';
    document.getElementById('loginOverlay').style.display = 'none';
    loadDashboard();
}