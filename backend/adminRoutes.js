// D:\DoAn_TourThaiNguyen\backend\adminRoutes.js
const jwt = require('jsonwebtoken');

module.exports = function registerAdminRoutes(app, db, JWT_SECRET, bcrypt) {
    // Cache danh sách cột của bảng guides & tour_schedules để tránh lệch tên cột
    let guideColsCache = null;
    let scheduleColsCache = null;

    async function getTableColumns(tableName) {
        const [rows] = await db.query(`SHOW COLUMNS FROM ${tableName}`);
        return rows.map((r) => r.Field);
    }

    async function getGuideCols() {
        if (!guideColsCache) guideColsCache = await getTableColumns('guides');
        return guideColsCache;
    }

    async function getScheduleCols() {
        if (!scheduleColsCache) scheduleColsCache = await getTableColumns('tour_schedules');
        return scheduleColsCache;
    }

    // Tự động đảm bảo có sẵn 1 tài khoản Admin để đăng nhập test ngay
    async function ensureDefaultAdmin() {
        try {
            const [rows] = await db.query(
                "SELECT id, password_hash FROM users WHERE email = 'admin@dahuong.vn' LIMIT 1"
            );
            if (rows.length === 0) {
                const hash = await bcrypt.hash('admin123', 10);
                await db.query(
                    "INSERT INTO users (full_name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, 'admin')",
                    ['Admin Dạ Hương', 'admin@dahuong.vn', '0912000999', hash]
                );
                console.log('[Admin] Đã tạo tài khoản mặc định: admin@dahuong.vn / admin123');
            } else if (!String(rows[0].password_hash || '').startsWith('$2')) {
                const hash = await bcrypt.hash('admin123', 10);
                await db.query('UPDATE users SET password_hash = ?, role = "admin" WHERE id = ?', [
                    hash,
                    rows[0].id
                ]);
                console.log('[Admin] Đã chuẩn hóa mật khẩu admin@dahuong.vn -> admin123');
            }
        } catch (err) {
            console.error('[Admin] Lỗi kiểm tra tài khoản admin:', err.message);
        }
    }
    ensureDefaultAdmin();

    // Middleware xác thực JWT + quyền Admin
    function verifyAdmin(req, res, next) {
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
        if (!token) {
            return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản quản trị!' });
        }
        try {
            const decoded = jwt.verify(token, JWT_SECRET);
            if (decoded.role !== 'admin') {
                return res.status(403).json({ message: 'Tài khoản này không có quyền quản trị!' });
            }
            req.admin = decoded;
            next();
        } catch (err) {
            return res.status(401).json({ message: 'Phiên đăng nhập hết hạn, vui lòng đăng nhập lại!' });
        }
    }

    // =========================================================================
    // MÀN HÌNH 07: DASHBOARD THỐNG KÊ & BÁO CÁO
    // =========================================================================
    app.get('/api/admin/dashboard', verifyAdmin, async (req, res) => {
        try {
            const [[revenueRow]] = await db.query(
                `SELECT
                    COALESCE(SUM(CASE WHEN status IN ('confirmed', 'completed') THEN total_price ELSE 0 END), 0) AS total_revenue,
                    COUNT(*) AS total_bookings,
                    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_bookings,
                    SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed_bookings,
                    SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_bookings,
                    SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_bookings
                 FROM bookings`
            );

            const [[userRow]] = await db.query(
                `SELECT
                    SUM(CASE WHEN role = 'customer' THEN 1 ELSE 0 END) AS total_customers,
                    SUM(CASE WHEN role = 'guide' THEN 1 ELSE 0 END) AS total_guides
                 FROM users`
            );

            const [[tourRow]] = await db.query(
                `SELECT
                    COUNT(*) AS total_tours,
                    SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_tours
                 FROM tours`
            );

            // Doanh thu theo tháng (tối đa 6 tháng gần nhất có dữ liệu)
            const [monthlyRevenue] = await db.query(
                `SELECT
                    DATE_FORMAT(created_at, '%m/%Y') AS month_label,
                    DATE_FORMAT(created_at, '%Y-%m') AS month_sort,
                    COALESCE(SUM(CASE WHEN status IN ('confirmed', 'completed') THEN total_price ELSE 0 END), 0) AS revenue,
                    COUNT(*) AS booking_count
                 FROM bookings
                 GROUP BY DATE_FORMAT(created_at, '%Y-%m'), DATE_FORMAT(created_at, '%m/%Y')
                 ORDER BY month_sort DESC
                 LIMIT 6`
            );

            // Top 5 tour được đặt nhiều nhất
            const [topTours] = await db.query(
                `SELECT
                    t.id,
                    t.name,
                    COUNT(b.id) AS booking_count,
                    COALESCE(SUM(b.adult_count + b.child_count), 0) AS total_guests,
                    COALESCE(SUM(CASE WHEN b.status IN ('confirmed', 'completed') THEN b.total_price ELSE 0 END), 0) AS revenue
                 FROM tours t
                 LEFT JOIN tour_schedules ts ON ts.tour_id = t.id
                 LEFT JOIN bookings b ON b.schedule_id = ts.id AND b.status != 'cancelled'
                 GROUP BY t.id, t.name
                 ORDER BY booking_count DESC, revenue DESC
                 LIMIT 5`
            );

            // 8 đơn đặt tour mới nhất
            const [recentBookings] = await db.query(
                `SELECT
                    b.id, b.booking_code, b.total_price, b.status, b.created_at,
                    b.adult_count, b.child_count,
                    u.full_name AS customer_name, u.phone AS customer_phone,
                    t.name AS tour_name, ts.start_date
                 FROM bookings b
                 JOIN users u ON b.user_id = u.id
                 JOIN tour_schedules ts ON b.schedule_id = ts.id
                 JOIN tours t ON ts.tour_id = t.id
                 ORDER BY b.created_at DESC
                 LIMIT 8`
            );

            res.json({
                kpi: {
                    total_revenue: Number(revenueRow.total_revenue || 0),
                    total_bookings: Number(revenueRow.total_bookings || 0),
                    pending_bookings: Number(revenueRow.pending_bookings || 0),
                    confirmed_bookings: Number(revenueRow.confirmed_bookings || 0),
                    completed_bookings: Number(revenueRow.completed_bookings || 0),
                    cancelled_bookings: Number(revenueRow.cancelled_bookings || 0),
                    total_customers: Number(userRow.total_customers || 0),
                    total_guides: Number(userRow.total_guides || 0),
                    total_tours: Number(tourRow.total_tours || 0),
                    active_tours: Number(tourRow.active_tours || 0)
                },
                monthly_revenue: monthlyRevenue.reverse(),
                top_tours: topTours,
                recent_bookings: recentBookings
            });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi tải Dashboard: ' + err.message });
        }
    });

    // =========================================================================
    // MÀN HÌNH 08: QUẢN LÝ TOUR DU LỊCH & LỊCH KHỞI HÀNH
    // =========================================================================
    app.get('/api/admin/tours', verifyAdmin, async (req, res) => {
        try {
            const { search = '', status = 'all' } = req.query;
            let sql = `
                SELECT
                    t.*,
                    (SELECT COUNT(*) FROM tour_schedules ts WHERE ts.tour_id = t.id AND ts.status = 'open') AS open_schedules_count,
                    (SELECT COALESCE(SUM(ts.available_slots), 0) FROM tour_schedules ts WHERE ts.tour_id = t.id AND ts.status = 'open') AS total_open_slots
                FROM tours t
                WHERE 1=1
            `;
            const params = [];

            if (search.trim()) {
                sql += ' AND (t.name LIKE ? OR t.destination LIKE ?)';
                params.push(`%${search.trim()}%`, `%${search.trim()}%`);
            }
            if (status && status !== 'all') {
                sql += ' AND t.status = ?';
                params.push(status);
            }
            sql += ' ORDER BY t.id DESC';

            const [rows] = await db.query(sql, params);
            res.json(rows);
        } catch (err) {
            res.status(500).json({ message: 'Lỗi lấy danh sách tour: ' + err.message });
        }
    });

    app.post('/api/admin/tours', verifyAdmin, async (req, res) => {
        try {
            const {
                name,
                duration_days = 1,
                price_adult,
                price_child = 0,
                departure_location = 'TP. Thái Nguyên',
                destination,
                max_guests = 20,
                thumbnail_url = '',
                description = '',
                itinerary = '',
                status = 'active'
            } = req.body;

            if (!name || !destination || !price_adult) {
                return res.status(400).json({ message: 'Vui lòng nhập Tên tour, Điểm đến và Giá người lớn!' });
            }

            const [result] = await db.query(
                `INSERT INTO tours
                 (name, duration_days, price_adult, price_child, departure_location, destination, max_guests, thumbnail_url, description, itinerary, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    name.trim(),
                    parseInt(duration_days, 10) || 1,
                    Number(price_adult),
                    Number(price_child) || 0,
                    departure_location.trim(),
                    destination.trim(),
                    parseInt(max_guests, 10) || 20,
                    thumbnail_url.trim(),
                    description.trim(),
                    itinerary.trim(),
                    status === 'inactive' ? 'inactive' : 'active'
                ]
            );
            res.status(201).json({ message: 'Thêm tour mới thành công!', id: result.insertId });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi thêm tour: ' + err.message });
        }
    });

    app.put('/api/admin/tours/:id', verifyAdmin, async (req, res) => {
        try {
            const tourId = req.params.id;
            const {
                name,
                duration_days,
                price_adult,
                price_child,
                departure_location,
                destination,
                max_guests,
                thumbnail_url,
                description,
                itinerary,
                status
            } = req.body;

            await db.query(
                `UPDATE tours
                 SET name = ?, duration_days = ?, price_adult = ?, price_child = ?,
                     departure_location = ?, destination = ?, max_guests = ?,
                     thumbnail_url = ?, description = ?, itinerary = ?, status = ?
                 WHERE id = ?`,
                [
                    name.trim(),
                    parseInt(duration_days, 10) || 1,
                    Number(price_adult),
                    Number(price_child) || 0,
                    (departure_location || 'TP. Thái Nguyên').trim(),
                    destination.trim(),
                    parseInt(max_guests, 10) || 20,
                    (thumbnail_url || '').trim(),
                    (description || '').trim(),
                    (itinerary || '').trim(),
                    status === 'inactive' ? 'inactive' : 'active',
                    tourId
                ]
            );
            res.json({ message: 'Cập nhật tour thành công!' });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi cập nhật tour: ' + err.message });
        }
    });

    app.patch('/api/admin/tours/:id/status', verifyAdmin, async (req, res) => {
        try {
            const { status } = req.body;
            await db.query('UPDATE tours SET status = ? WHERE id = ?', [
                status === 'inactive' ? 'inactive' : 'active',
                req.params.id
            ]);
            res.json({ message: 'Đã cập nhật trạng thái tour!' });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi đổi trạng thái tour: ' + err.message });
        }
    });

    // Lấy danh sách lịch khởi hành của 1 tour
    app.get('/api/admin/tours/:id/schedules', verifyAdmin, async (req, res) => {
        try {
            const [rows] = await db.query(
                'SELECT * FROM tour_schedules WHERE tour_id = ? ORDER BY start_date ASC',
                [req.params.id]
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ message: 'Lỗi lấy lịch khởi hành: ' + err.message });
        }
    });

    // Thêm lịch khởi hành mới cho 1 tour
    app.post('/api/admin/tours/:id/schedules', verifyAdmin, async (req, res) => {
        try {
            const tourId = req.params.id;
            const { start_date, end_date, available_slots = 20 } = req.body;
            if (!start_date || !end_date) {
                return res.status(400).json({ message: 'Vui lòng chọn ngày khởi hành và ngày kết thúc!' });
            }

            const slots = parseInt(available_slots, 10) || 20;
            const cols = await getScheduleCols();
            const insertCols = ['tour_id', 'start_date', 'end_date', 'available_slots', 'status'];
            const insertVals = [tourId, start_date, end_date, slots, 'open'];

            if (cols.includes('total_slots')) {
                insertCols.push('total_slots');
                insertVals.push(slots);
            }

            const placeholders = insertCols.map(() => '?').join(', ');
            const [result] = await db.query(
                `INSERT INTO tour_schedules (${insertCols.join(', ')}) VALUES (${placeholders})`,
                insertVals
            );
            res.status(201).json({ message: 'Đã thêm lịch khởi hành!', id: result.insertId });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi thêm lịch khởi hành: ' + err.message });
        }
    });

    app.patch('/api/admin/schedules/:id/status', verifyAdmin, async (req, res) => {
        try {
            const { status } = req.body;
            const validStatus = ['open', 'full', 'closed'].includes(status) ? status : 'closed';
            await db.query('UPDATE tour_schedules SET status = ? WHERE id = ?', [
                validStatus,
                req.params.id
            ]);
            res.json({ message: 'Đã cập nhật trạng thái lịch khởi hành!' });
        } catch (err) {
            res.status(500).json({ message: 'Lỗi cập nhật lịch: ' + err.message });
        }
    });

    // =========================================================================
    // MÀN HÌNH 09: QUẢN LÝ ĐƠN ĐẶT TOUR & PHÂN CÔNG HƯỚNG DẪN VIÊN
    // =========================================================================
    app.get('/api/admin/bookings', verifyAdmin, async (req, res) => {
        try {
            const { status = 'all', search = '' } = req.query;
            let sql = `
                SELECT
                    b.id, b.booking_code, b.adult_count, b.child_count, b.total_price,
                    b.status, b.note, b.created_at, b.guide_id, b.schedule_id,
                    u.full_name AS customer_name, u.phone AS customer_phone, u.email AS customer_email,
                    t.id AS tour_id, t.name AS tour_name, t.duration_days,
                    ts.start_date, ts.end_date,
                    p.method AS payment_method, p.status AS payment_status, p.transaction_code,
                    gu.full_name AS guide_name, gu.phone AS guide_phone
                FROM bookings b
                JOIN users u ON b.user_id = u.id
                JOIN tour_schedules ts ON b.schedule_id = ts.id
                JOIN tours t ON ts.tour_id = t.id
                LEFT JOIN payments p ON p.booking_id = b.id
                LEFT JOIN guides g ON b.guide_id = g.id
                LEFT JOIN users gu ON g.user_id = gu.id
                WHERE 1=1
            `;
            const params = [];

            if (status && status !== 'all') {
                sql += ' AND b.status = ?';
                params.push(status);
            }
            if (search.trim()) {
                sql += ' AND (b.booking_code LIKE ? OR u.full_name LIKE ? OR u.phone LIKE ? OR t.name LIKE ?)';
                const kw = `%${search.trim()}%`;
                params.push(kw, kw, kw, kw);
            }
            sql += ' ORDER BY b.created_at DESC';

            const [rows] = await db.query(sql, params);
            res.json(rows);
        } catch (err) {
            res.status(500).json({ message: 'Lỗi lấy danh sách đơn: ' + err.message });
        }
    });

    // Cập nhật trạng thái đơn + Phân công HDV + Cập nhật trạng thái thanh toán
    app.put('/api/admin/bookings/:id', verifyAdmin, async (req, res) => {
        const connection = await db.getConnection();
        try {
            const bookingId = req.params.id;
            const { status, guide_id, payment_status } = req.body;

            await connection.beginTransaction();

            const [rows] = await connection.query(
                'SELECT * FROM bookings WHERE id = ? FOR UPDATE',
                [bookingId]
            );
            if (rows.length === 0) {
                await connection.rollback();
                connection.release();
                return res.status(404).json({ message: 'Không tìm thấy đơn đặt tour!' });
            }

            const oldBooking = rows[0];
            const newStatus = ['pending', 'confirmed', 'completed', 'cancelled'].includes(status)
                ? status
                : oldBooking.status;
            const newGuideId = guide_id ? parseInt(guide_id, 10) : null;

            await connection.query(
                'UPDATE bookings SET status = ?, guide_id = ? WHERE id = ?',
                [newStatus, newGuideId, bookingId]
            );

            // Nếu Admin chuyển đơn sang Hủy (từ trạng thái chưa hủy) -> hoàn lại số chỗ trống
            if (oldBooking.status !== 'cancelled' && newStatus === 'cancelled') {
                const totalGuests = oldBooking.adult_count + oldBooking.child_count;
                await connection.query(
                    `UPDATE tour_schedules
                     SET available_slots = available_slots + ?,
                         status = IF(status = 'full', 'open', status)
                     WHERE id = ?`,
                    [totalGuests, oldBooking.schedule_id]
                );
            }

            // Cập nhật trạng thái thanh toán nếu Admin chọn
            if (payment_status && ['unpaid', 'paid', 'refunded'].includes(payment_status)) {
                await connection.query(
                    `UPDATE payments
                     SET status = ?,
                         paid_at = CASE WHEN ? = 'paid' AND paid_at IS NULL THEN NOW() ELSE paid_at END
                     WHERE booking_id = ?`,
                    [payment_status, payment_status, bookingId]
                );
            }

            await connection.commit();
            connection.release();
            res.json({ message: 'Đã cập nhật đơn đặt tour thành công!' });
        } catch (err) {
            await connection.rollback();
            connection.release();
            res.status(500).json({ message: 'Lỗi cập nhật đơn: ' + err.message });
        }
    });

    // =========================================================================
    // MÀN HÌNH 10: QUẢN LÝ KHÁCH HÀNG & HƯỚNG DẪN VIÊN
    // =========================================================================
    app.get('/api/admin/customers', verifyAdmin, async (req, res) => {
        try {
            const { search = '' } = req.query;
            let sql = `
                SELECT
                    u.id, u.full_name, u.email, u.phone, u.created_at,
                    COUNT(b.id) AS total_bookings,
                    COALESCE(SUM(CASE WHEN b.status IN ('confirmed', 'completed') THEN b.total_price ELSE 0 END), 0) AS total_spent
                FROM users u
                LEFT JOIN bookings b ON b.user_id = u.id
                WHERE u.role = 'customer'
            `;
            const params = [];
            if (search.trim()) {
                sql += ' AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)';
                const kw = `%${search.trim()}%`;
                params.push(kw, kw, kw);
            }
            sql += ' GROUP BY u.id, u.full_name, u.email, u.phone, u.created_at ORDER BY u.id DESC';

            const [rows] = await db.query(sql, params);
            res.json(rows);
        } catch (err) {
            res.status(500).json({ message: 'Lỗi lấy danh sách khách hàng: ' + err.message });
        }
    });

    app.get('/api/admin/guides', verifyAdmin, async (req, res) => {
        try {
            const [rows] = await db.query(
                `SELECT
                    g.*,
                    u.full_name, u.email, u.phone,
                    (SELECT COUNT(*) FROM bookings b WHERE b.guide_id = g.id AND b.status IN ('confirmed', 'completed')) AS assigned_tours
                 FROM guides g
                 JOIN users u ON g.user_id = u.id
                 ORDER BY g.id DESC`
            );
            res.json(rows);
        } catch (err) {
            res.status(500).json({ message: 'Lỗi lấy danh sách hướng dẫn viên: ' + err.message });
        }
    });

    app.post('/api/admin/guides', verifyAdmin, async (req, res) => {
        const connection = await db.getConnection();
        try {
            const {
                full_name,
                email,
                phone,
                password = 'guide123',
                license_number = '',
                experience_years = 1,
                languages = 'Tiếng Việt',
                status = 'available'
            } = req.body;

            if (!full_name || !email || !phone) {
                connection.release();
                return res.status(400).json({ message: 'Vui lòng nhập Họ tên, Email và SĐT của HDV!' });
            }

            await connection.beginTransaction();

            const [existing] = await connection.query('SELECT id FROM users WHERE email = ?', [email.trim()]);
            if (existing.length > 0) {
                await connection.rollback();
                connection.release();
                return res.status(409).json({ message: 'Email này đã tồn tại trong hệ thống!' });
            }

            const hash = await bcrypt.hash(password || 'guide123', 10);
            const [userRes] = await connection.query(
                "INSERT INTO users (full_name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, 'guide')",
                [full_name.trim(), email.trim(), phone.trim(), hash]
            );

            const cols = await getGuideCols();
            const gCols = ['user_id'];
            const gVals = [userRes.insertId];

            if (cols.includes('license_number')) {
                gCols.push('license_number');
                gVals.push(license_number.trim() || `HDV-TN-${Date.now().toString().slice(-4)}`);
            } else if (cols.includes('certificate_code')) {
                gCols.push('certificate_code');
                gVals.push(license_number.trim() || `HDV-TN-${Date.now().toString().slice(-4)}`);
            }
            if (cols.includes('experience_years')) {
                gCols.push('experience_years');
                gVals.push(parseInt(experience_years, 10) || 1);
            }
            if (cols.includes('languages')) {
                gCols.push('languages');
                gVals.push(languages.trim() || 'Tiếng Việt');
            }
            if (cols.includes('status')) {
                gCols.push('status');
                gVals.push(status || 'available');
            }

            const placeholders = gCols.map(() => '?').join(', ');
            const [guideRes] = await connection.query(
                `INSERT INTO guides (${gCols.join(', ')}) VALUES (${placeholders})`,
                gVals
            );

            await connection.commit();
            connection.release();
            res.status(201).json({ message: 'Đã thêm hướng dẫn viên mới!', id: guideRes.insertId });
        } catch (err) {
            await connection.rollback();
            connection.release();
            res.status(500).json({ message: 'Lỗi thêm hướng dẫn viên: ' + err.message });
        }
    });

    app.put('/api/admin/guides/:id', verifyAdmin, async (req, res) => {
        const connection = await db.getConnection();
        try {
            const guideId = req.params.id;
            const { full_name, phone, license_number, experience_years, languages, status } = req.body;

            await connection.beginTransaction();
            const [gRows] = await connection.query('SELECT * FROM guides WHERE id = ?', [guideId]);
            if (gRows.length === 0) {
                await connection.rollback();
                connection.release();
                return res.status(404).json({ message: 'Không tìm thấy hướng dẫn viên!' });
            }

            await connection.query('UPDATE users SET full_name = ?, phone = ? WHERE id = ?', [
                full_name.trim(),
                phone.trim(),
                gRows[0].user_id
            ]);

            const cols = await getGuideCols();
            const updates = [];
            const vals = [];
            if (cols.includes('license_number') && license_number !== undefined) {
                updates.push('license_number = ?');
                vals.push(license_number.trim());
            } else if (cols.includes('certificate_code') && license_number !== undefined) {
                updates.push('certificate_code = ?');
                vals.push(license_number.trim());
            }
            if (cols.includes('experience_years') && experience_years !== undefined) {
                updates.push('experience_years = ?');
                vals.push(parseInt(experience_years, 10) || 1);
            }
            if (cols.includes('languages') && languages !== undefined) {
                updates.push('languages = ?');
                vals.push(languages.trim());
            }
            if (cols.includes('status') && status !== undefined) {
                updates.push('status = ?');
                vals.push(status);
            }

            if (updates.length > 0) {
                vals.push(guideId);
                await connection.query(`UPDATE guides SET ${updates.join(', ')} WHERE id = ?`, vals);
            }

            await connection.commit();
            connection.release();
            res.json({ message: 'Đã cập nhật thông tin hướng dẫn viên!' });
        } catch (err) {
            await connection.rollback();
            connection.release();
            res.status(500).json({ message: 'Lỗi cập nhật HDV: ' + err.message });
        }
    });
};