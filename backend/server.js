const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const loadedKey = (process.env.GEMINI_API_KEY || '').trim();
console.log(
    '[Config] GEMINI_API_KEY:',
    loadedKey ? `Đã nhận (${loadedKey.slice(0, 8)}...)` : 'CHƯA TÌM THẤY TRONG .env!'
);
const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(express.json());


// Kết nối MySQL dạng Pool
const db = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'tour_thainguyen',
    ssl: process.env.DB_SSL === 'true'
        ? { minVersion: 'TLSv1.2', rejectUnauthorized: true }
        : undefined,
    waitForConnections: true,
    connectionLimit: 10
});

const JWT_SECRET = process.env.JWT_SECRET || 'dahuong_tourist_secret_key_2026';

db.query('SELECT 1')
    .then(() => console.log('Đã kết nối MySQL thành công!'))
    .catch((err) => console.error('Lỗi kết nối MySQL:', err.message));

// ================= AUTH API (Màn hình 01) =================

// 1. Đăng ký tài khoản khách hàng
app.post('/api/auth/register', async (req, res) => {
    try {
        const { full_name, email, phone, password } = req.body;

        if (!full_name || !email || !phone || !password) {
            return res.status(400).json({ message: 'Vui lòng nhập đầy đủ thông tin!' });
        }
        if (password.length < 6) {
            return res.status(400).json({ message: 'Mật khẩu phải có ít nhất 6 ký tự!' });
        }

        // Kiểm tra email đã tồn tại chưa
        const [existing] = await db.query('SELECT id FROM users WHERE email = ?', [email.trim()]);
        if (existing.length > 0) {
            return res.status(409).json({ message: 'Email này đã được đăng ký!' });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const [result] = await db.query(
            "INSERT INTO users (full_name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, 'customer')",
            [full_name.trim(), email.trim(), phone.trim(), passwordHash]
        );

        const user = {
            id: result.insertId,
            full_name: full_name.trim(),
            email: email.trim(),
            phone: phone.trim(),
            role: 'customer'
        };

        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.status(201).json({
            message: 'Đăng ký thành công!',
            token,
            user
        });
    } catch (err) {
        res.status(500).json({ message: 'Lỗi máy chủ: ' + err.message });
    }
});

// 2. Đăng nhập (hỗ trợ cả Email hoặc Số điện thoại)
app.post('/api/auth/login', async (req, res) => {
    try {
        const { identifier, password } = req.body;

        if (!identifier || !password) {
            return res.status(400).json({ message: 'Vui lòng nhập Email/SĐT và mật khẩu!' });
        }

        const [users] = await db.query(
            'SELECT * FROM users WHERE email = ? OR phone = ? LIMIT 1',
            [identifier.trim(), identifier.trim()]
        );

        if (users.length === 0) {
            return res.status(401).json({ message: 'Tài khoản không tồn tại!' });
        }

        const dbUser = users[0];
        const isMatch = await bcrypt.compare(password, dbUser.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'Mật khẩu không chính xác!' });
        }

        const user = {
            id: dbUser.id,
            full_name: dbUser.full_name,
            email: dbUser.email,
            phone: dbUser.phone,
            role: dbUser.role
        };

        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.json({
            message: 'Đăng nhập thành công!',
            token,
            user
        });
    } catch (err) {
        res.status(500).json({ message: 'Lỗi máy chủ: ' + err.message });
    }
});

// ================= TOUR API (Màn hình 02 & 03) =================

app.get('/api/tours', async (req, res) => {
    try {
        const { search } = req.query;
        let sql = "SELECT * FROM tours WHERE status = 'active'";
        const params = [];

        if (search) {
            sql += ' AND (name LIKE ? OR destination LIKE ?)';
            params.push(`%${search}%`, `%${search}%`);
        }

        sql += ' ORDER BY id ASC';
        const [rows] = await db.query(sql, params);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/tours/:id', async (req, res) => {
    try {
        const tourId = req.params.id;
        const [tours] = await db.query('SELECT * FROM tours WHERE id = ?', [tourId]);

        if (tours.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy tour' });
        }

        const [images] = await db.query(
            'SELECT id, image_url, caption FROM tour_images WHERE tour_id = ?',
            [tourId]
        );
        const [schedules] = await db.query(
            "SELECT * FROM tour_schedules WHERE tour_id = ? AND status = 'open' ORDER BY start_date ASC",
            [tourId]
        );

        res.json({
            ...tours[0],
            images,
            schedules
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});
// ================= BOOKING API (Màn hình 04 & 05) =================

// 1. Tạo đơn đặt tour mới + Thanh toán giả lập (dùng Transaction tránh đặt quá chỗ)
app.post('/api/bookings', async (req, res) => {
    const connection = await db.getConnection();
    try {
        const {
            user_id,
            schedule_id,
            adult_count,
            child_count = 0,
            payment_method = 'qr_transfer',
            note = ''
        } = req.body;

        const adults = parseInt(adult_count, 10) || 0;
        const children = parseInt(child_count, 10) || 0;
        const totalGuests = adults + children;

        if (!user_id || !schedule_id || adults < 1 || children < 0) {
            connection.release();
            return res.status(400).json({ message: 'Thông tin đặt tour không hợp lệ!' });
        }

        await connection.beginTransaction();

        // Khóa dòng lịch khởi hành để kiểm tra số chỗ còn trống
        const [schedules] = await connection.query(
            `SELECT ts.*, t.price_adult, t.price_child, t.name AS tour_name
             FROM tour_schedules ts
             JOIN tours t ON ts.tour_id = t.id
             WHERE ts.id = ? FOR UPDATE`,
            [schedule_id]
        );

        if (schedules.length === 0) {
            await connection.rollback();
            connection.release();
            return res.status(404).json({ message: 'Không tìm thấy lịch khởi hành!' });
        }

        const schedule = schedules[0];
        if (schedule.status !== 'open' || schedule.available_slots < totalGuests) {
            await connection.rollback();
            connection.release();
            return res.status(400).json({
                message: `Lịch khởi hành này chỉ còn ${schedule.available_slots} chỗ trống!`
            });
        }

        // Tính tổng tiền ở phía Server
        const totalPrice = adults * Number(schedule.price_adult) + children * Number(schedule.price_child);

        // Sinh mã đơn duy nhất: DH-YYYYMMDD-XXXX
        const now = new Date();
        const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
        const randPart = Math.floor(1000 + Math.random() * 9000);
        const bookingCode = `DH-${datePart}-${randPart}`;

        // Lưu đơn đặt tour (trạng thái chờ công ty xác nhận & phân công HDV)
        const [bookingResult] = await connection.query(
            `INSERT INTO bookings (user_id, schedule_id, booking_code, adult_count, child_count, total_price, status, note)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
            [user_id, schedule_id, bookingCode, adults, children, totalPrice, note.trim() || null]
        );
        const bookingId = bookingResult.insertId;

        // Trừ số chỗ trống trong tour_schedules
        const newSlots = schedule.available_slots - totalGuests;
        const newScheduleStatus = newSlots === 0 ? 'full' : 'open';
        await connection.query(
            'UPDATE tour_schedules SET available_slots = ?, status = ? WHERE id = ?',
            [newSlots, newScheduleStatus, schedule_id]
        );

        // Lưu thông tin thanh toán giả lập (QR mô phỏng thanh toán ngay, tiền mặt để unpaid)
        const method = payment_method === 'cash' ? 'cash' : 'qr_transfer';
        const paymentStatus = method === 'qr_transfer' ? 'paid' : 'unpaid';
        const transactionCode = method === 'qr_transfer' ? `VQR-${bookingCode}` : null;
        const paidAt = method === 'qr_transfer' ? new Date() : null;

        await connection.query(
            `INSERT INTO payments (booking_id, amount, method, status, transaction_code, paid_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [bookingId, totalPrice, method, paymentStatus, transactionCode, paidAt]
        );

        await connection.commit();
        connection.release();

        res.status(201).json({
            message: 'Đặt tour thành công!',
            booking_id: bookingId,
            booking_code: bookingCode,
            total_price: totalPrice,
            payment_status: paymentStatus
        });
    } catch (err) {
        await connection.rollback();
        connection.release();
        res.status(500).json({ message: 'Lỗi tạo đơn: ' + err.message });
    }
});

// 2. Lấy danh sách đơn đặt tour của một khách hàng
app.get('/api/bookings/user/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const { status } = req.query;

        let sql = `
            SELECT
                b.id,
                b.booking_code,
                b.adult_count,
                b.child_count,
                b.total_price,
                b.status,
                b.note,
                b.created_at,
                t.id AS tour_id,
                t.name AS tour_name,
                t.duration_days,
                t.thumbnail_url,
                ts.start_date,
                ts.end_date,
                p.method AS payment_method,
                p.status AS payment_status,
                p.transaction_code,
                gu.full_name AS guide_name,
                gu.phone AS guide_phone
            FROM bookings b
            JOIN tour_schedules ts ON b.schedule_id = ts.id
            JOIN tours t ON ts.tour_id = t.id
            LEFT JOIN payments p ON p.booking_id = b.id
            LEFT JOIN guides g ON b.guide_id = g.id
            LEFT JOIN users gu ON g.user_id = gu.id
            WHERE b.user_id = ?
        `;
        const params = [userId];

        if (status && status !== 'all') {
            sql += ' AND b.status = ?';
            params.push(status);
        }

        sql += ' ORDER BY b.created_at DESC';
        const [rows] = await db.query(sql, params);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ message: 'Lỗi lấy danh sách đơn: ' + err.message });
    }
});

// 3. Khách hàng hủy đơn (chỉ cho phép khi đang ở trạng thái pending)
app.put('/api/bookings/:id/cancel', async (req, res) => {
    const connection = await db.getConnection();
    try {
        const bookingId = req.params.id;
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

        const booking = rows[0];
        if (booking.status !== 'pending') {
            await connection.rollback();
            connection.release();
            return res.status(400).json({
                message: 'Chỉ có thể hủy đơn khi đang ở trạng thái Chờ xác nhận!'
            });
        }

        // Cập nhật trạng thái đơn sang cancelled
        await connection.query(
            "UPDATE bookings SET status = 'cancelled' WHERE id = ?",
            [bookingId]
        );

        // Hoàn lại số chỗ trống cho lịch khởi hành
        const totalGuests = booking.adult_count + booking.child_count;
        await connection.query(
            `UPDATE tour_schedules
             SET available_slots = available_slots + ?,
                 status = IF(status = 'full', 'open', status)
             WHERE id = ?`,
            [totalGuests, booking.schedule_id]
        );

        // Nếu đã thanh toán QR giả lập thì chuyển sang refunded
        await connection.query(
            "UPDATE payments SET status = 'refunded' WHERE booking_id = ? AND status = 'paid'",
            [bookingId]
        );

        await connection.commit();
        connection.release();

        res.json({ message: 'Đã hủy đơn đặt tour thành công!' });
    } catch (err) {
        await connection.rollback();
        connection.release();
        res.status(500).json({ message: 'Lỗi hủy đơn: ' + err.message });
    }
});
// ================= AI CHATBOT API (Màn hình 06 - Bản nâng cấp) =================

function formatDateVN(rawDate) {
    if (!rawDate) return '';
    const d = new Date(rawDate);
    if (Number.isNaN(d.getTime())) return String(rawDate).slice(0, 10);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
}

function buildFallbackReply(userMessage, tours) {
    const q = userMessage.toLowerCase();
    let matched = [...tours];

    if (q.includes('1 ngày') || q.includes('trong ngày')) {
        matched = matched.filter((t) => t.duration_days === 1);
    } else if (q.includes('2 ngày') || q.includes('2n1đ') || q.includes('qua đêm')) {
        matched = matched.filter((t) => t.duration_days >= 2);
    }

    const underK = q.match(/dưới\s*(\d+)\s*k/);
    const underTr = q.match(/dưới\s*(\d+(?:[.,]\d+)?)\s*(?:tr|triệu)/);
    if (underK) {
        matched = matched.filter((t) => Number(t.price_adult) <= parseInt(underK[1], 10) * 1000);
    } else if (underTr) {
        matched = matched.filter((t) => Number(t.price_adult) <= parseFloat(underTr[1].replace(',', '.')) * 1000000);
    }

    const picked = (matched.length > 0 ? matched : tours).slice(0, 3);
    return {
        reply:
            'Hiện tại kết nối AI đang tạm gián đoạn nên mình lọc nhanh vài tour phù hợp từ hệ thống cho bạn tham khảo nhé! ' +
            'Bạn bấm vào thẻ tour bên dưới để xem chi tiết lịch trình và ngày khởi hành.',
        suggested_tours: picked
    };
}

app.post('/api/chat', async (req, res) => {
    try {
        const { message, history = [], user_id = null, session_id = null } = req.body;
        if (!message || !message.trim()) {
            return res.status(400).json({ message: 'Vui lòng nhập câu hỏi!' });
        }

        const userMsg = message.trim();

        // 1. Tạo hoặc dùng lại phiên chat trong bảng chat_sessions
        let activeSessionId = session_id;
        try {
            if (!activeSessionId) {
                const [sessionRes] = await db.query(
                    'INSERT INTO chat_sessions (user_id) VALUES (?)',
                    [user_id || null]
                );
                activeSessionId = sessionRes.insertId;
            }
            await db.query(
                "INSERT INTO chat_messages (session_id, sender, content) VALUES (?, 'user', ?)",
                [activeSessionId, userMsg]
            );
        } catch (dbLogErr) {
            console.error('[AI Chat] Cảnh báo lưu tin nhắn user:', dbLogErr.message);
        }

        // 2. Truy vấn đầy đủ dữ liệu tour thật + lịch trình + lịch khởi hành từ MySQL (RAG)
        const [tours] = await db.query(
            "SELECT * FROM tours WHERE status = 'active' ORDER BY id ASC"
        );
        const [schedules] = await db.query(
            "SELECT tour_id, start_date, end_date, available_slots FROM tour_schedules WHERE status = 'open' ORDER BY start_date ASC"
        );

        const scheduleMap = {};
        for (const s of schedules) {
            if (!scheduleMap[s.tour_id]) scheduleMap[s.tour_id] = [];
            scheduleMap[s.tour_id].push(
                `${formatDateVN(s.start_date)} -> ${formatDateVN(s.end_date)} (còn ${s.available_slots} chỗ)`
            );
        }

        const tourContext = tours.map((t) => {
            const schedList = scheduleMap[t.id]?.join('; ') || 'Liên hệ xếp lịch riêng';
            return [
                `[TOUR ID: ${t.id}] ${t.name}`,
                `- Thời lượng: ${t.duration_days} ngày | Điểm đón: ${t.departure_location} | Điểm đến: ${t.destination}`,
                `- Giá người lớn: ${Number(t.price_adult).toLocaleString('vi-VN')} đ | Giá trẻ em: ${Number(t.price_child).toLocaleString('vi-VN')} đ | Tối đa: ${t.max_guests} khách`,
                `- Mô tả: ${t.description || ''}`,
                `- Lịch trình chi tiết: ${(t.itinerary || '').replace(/\n/g, ' | ')}`,
                `- Lịch khởi hành đang mở: ${schedList}`
            ].join('\n');
        }).join('\n\n');

        const apiKey = process.env.GEMINI_API_KEY;
        const hasValidKey = apiKey && apiKey.trim() !== '' && !apiKey.includes('DAN_API_KEY');

        let replyText = '';
        let suggestedTours = [];
        let mode = 'fallback';

        if (!hasValidKey) {
            console.log('[AI Chat] Chưa có GEMINI_API_KEY thật trong .env -> đang chạy FALLBACK');
            const fb = buildFallbackReply(userMsg, tours);
            replyText = fb.reply;
            suggestedTours = fb.suggested_tours;
        } else {
            const todayStr = formatDateVN(new Date());
            const systemInstruction = `Bạn là Hương – trợ lý ảo AI thông minh, thân thiện và am hiểu như người bản địa của công ty lữ hành Dạ Hương Tourist (Thái Nguyên). Hôm nay là ngày ${todayStr}.

PHONG CÁCH TRÒ CHUYỆN:
- Nói chuyện tự nhiên, gần gũi, có cảm xúc, linh hoạt như một người bạn am hiểu du lịch (tuyệt đối không rập khuôn, không mở đầu máy móc kiểu "Dựa trên dữ liệu hiện có...").
- Khách hỏi BẤT KỲ điều gì bạn đều trả lời thông minh và hữu ích: từ kiến thức chung, thời tiết, đặc sản Thái Nguyên (chè Tân Cương, bánh chưng Bờ Đậu, cơm lam Định Hóa, cá Hồ Núi Cốc, cá tầm La Bằng...), kinh nghiệm chuẩn bị đồ, so sánh địa điểm, tính tổng chi phí giúp khách, cho đến tán gẫu vui vẻ.
- Khi câu hỏi liên quan đến chuyến đi, điểm đến, ngân sách hoặc nhu cầu đặt tour, hãy khéo léo lồng ghép gợi ý các tour phù hợp của Dạ Hương Tourist và trả ID các tour đó vào mảng "tour_ids". Nếu khách chỉ chào hỏi hoặc hỏi chuyện ngoài lề không liên quan đến tour cụ thể, cứ trả lời tự nhiên và để "tour_ids": [].
- Trình bày thoáng, dễ đọc trên màn hình điện thoại (không dùng ký hiệu markdown rối mắt như ** hay ### vì app hiển thị văn bản thuần; có thể dùng gạch đầu dòng "-" và xuống dòng rõ ràng).

QUY TẮC CHÍNH XÁC DỮ LIỆU:
- Với tên tour, giá vé người lớn/trẻ em, lịch trình từng bữa và ngày khởi hành của Dạ Hương Tourist: CHỈ sử dụng đúng số liệu thật từ danh sách CSDL bên dưới, không tự bịa tour mới hay sai giá. Nếu khách nhờ tính tiền (ví dụ 2 người lớn + 1 trẻ em), hãy nhân đúng giá trong CSDL và ghi rõ phép tính.

DỮ LIỆU TOUR THẬT TỪ CSDL DẠ HƯƠNG TOURIST:
${tourContext}`;

            const recentHistory = Array.isArray(history) ? history.slice(-12) : [];
            const contents = recentHistory.map((item) => ({
                role: item.role === 'user' ? 'user' : 'model',
                parts: [{ text: String(item.text || '') }]
            }));
            contents.push({
                role: 'user',
                parts: [{ text: userMsg }]
            });

            const trimmedKey = apiKey.trim();
const aiStudioUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${trimmedKey}`;
const vertexUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent?key=${trimmedKey}`;

            // Key AQ. ưu tiên gọi thẳng cổng Vertex AI để không mất thời gian thử sai
            const endpoints = trimmedKey.startsWith('AQ.')
                ? [vertexUrl, aiStudioUrl]
                : [aiStudioUrl, vertexUrl];

            const baseGenerationConfig = {
                temperature: 0.75,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        reply: { type: 'STRING' },
                        tour_ids: {
                            type: 'ARRAY',
                            items: { type: 'INTEGER' }
                        }
                    },
                    required: ['reply', 'tour_ids']
                }
            };

            const buildPayload = (disableThinking) => JSON.stringify({
                systemInstruction: { parts: [{ text: systemInstruction }] },
                contents,
                generationConfig: disableThinking
                    ? { ...baseGenerationConfig, thinkingConfig: { thinkingBudget: 0 } }
                    : baseGenerationConfig
            });

            const startTime = Date.now();
            let apiRes = null;
            let lastErrText = '';

            for (const url of endpoints) {
                // Tắt thinking thừa để bot phản hồi trong 1-3 giây
                let resTry = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: buildPayload(true)
                });
                if (resTry.status === 400) {
                    resTry = await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: buildPayload(false)
                    });
                }
                if (resTry.ok) {
                    apiRes = resTry;
                    break;
                }
                lastErrText = `HTTP ${resTry.status}: ${await resTry.text()}`;
            }

            if (!apiRes) {
                console.error('[AI Chat] Lỗi gọi Gemini:', lastErrText);
                const fb = buildFallbackReply(userMsg, tours);
                replyText = fb.reply;
                suggestedTours = fb.suggested_tours;
            } else {
                const data = await apiRes.json();
                const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                const cleaned = rawText.replace(/```json|```/g, '').trim();
                const parsed = JSON.parse(cleaned);
                const ids = Array.isArray(parsed.tour_ids) ? parsed.tour_ids.map(Number) : [];

                replyText = parsed.reply || 'Mình nghe đây, bạn muốn hỏi thêm gì về du lịch Thái Nguyên nè?';
                suggestedTours = tours.filter((t) => ids.includes(t.id));
                mode = 'gemini';
                console.log(`[AI Chat] Đang dùng: GEMINI (${Date.now() - startTime}ms) | Gợi ý ${suggestedTours.length} tour`);
            }
        }

        // 3. Lưu câu trả lời của AI vào bảng chat_messages
        try {
            if (activeSessionId) {
                await db.query(
                    "INSERT INTO chat_messages (session_id, sender, content) VALUES (?, 'assistant', ?)",
                    [activeSessionId, replyText]
                );
            }
        } catch (dbLogErr) {
            console.error('[AI Chat] Cảnh báo lưu tin nhắn assistant:', dbLogErr.message);
        }

        res.json({
            session_id: activeSessionId,
            reply: replyText,
            suggested_tours: suggestedTours,
            mode
        });
    } catch (err) {
        console.error('[AI Chat] Lỗi hệ thống:', err.message);
        res.status(500).json({ message: 'Lỗi xử lý trợ lý AI: ' + err.message });
    }
});
// ================= WEB QUẢN TRỊ (Màn hình 07 - 10) =================
const registerAdminRoutes = require('./adminRoutes');
registerAdminRoutes(app, db, JWT_SECRET, bcrypt);
app.use('/admin', express.static(path.join(__dirname, '../admin')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server đang chạy tại http://0.0.0.0:${PORT}`);
});
//cd D:\DoAn_TourThaiNguyen\backend
//node server.js