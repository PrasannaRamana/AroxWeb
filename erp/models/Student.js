const { getDb } = require('../config/database');

class Student {
  static findById(id) {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE id = ? AND deleted_at IS NULL').get(id);
  }

  static findByStudentId(studentId) {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE student_id = ? AND deleted_at IS NULL').get(studentId);
  }

  static findByUserId(userId) {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(userId);
  }

  static findByEmail(email) {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND deleted_at IS NULL').get(email);
  }

  static create(data) {
    const db = getDb();
    const payload = {
      user_id: data.user_id || null,
      student_id: data.student_id,
      photo: data.photo || null,
      first_name: data.first_name || '',
      last_name: data.last_name || '',
      email: String(data.email || '').trim().toLowerCase(),
      phone: data.phone || 'N/A',
      gender: data.gender || null,
      dob: data.dob || null,
      address: data.address || '',
      city: data.city || '',
      state: data.state || '',
      pincode: data.pincode || '',
      college: data.college !== undefined ? data.college : null,
      university: data.university || '',
      degree: data.degree !== undefined ? data.degree : null,
      department: data.department !== undefined ? data.department : null,
      year_of_study: data.year_of_study || '',
      graduation_year: data.graduation_year || '',
      roll_number: data.roll_number || '',
      referred_by: data.referred_by || null,
      referral_code: data.referral_code ? String(data.referral_code).trim().toUpperCase() : null,
      profile_completed: data.profile_completed !== undefined ? Number(data.profile_completed) : 1
    };
    const result = db.prepare(`
      INSERT INTO students (
        user_id, student_id, photo, first_name, last_name, email, phone,
        gender, dob, address, city, state, pincode,
        college, university, degree, department, year_of_study, graduation_year, roll_number,
        referred_by, referral_code, profile_completed, status
      ) VALUES (
        @user_id, @student_id, @photo, @first_name, @last_name, @email, @phone,
        @gender, @dob, @address, @city, @state, @pincode,
        @college, @university, @degree, @department, @year_of_study, @graduation_year, @roll_number,
        @referred_by, @referral_code, @profile_completed, 'active'
      )
    `).run(payload);

    return { id: result.lastInsertRowid, ...payload };
  }

  static update(id, data) {
    const db = getDb();
    const fields = Object.keys(data).map(key => `${key} = @${key}`).join(', ');
    data.id = id;
    db.prepare(`UPDATE students SET ${fields}, updated_at = CURRENT_TIMESTAMP WHERE id = @id`).run(data);
  }

  static getAll({ page = 1, limit = 20, status, search, course_id } = {}) {
    const db = getDb();
    let query = 'SELECT s.* FROM students s WHERE s.deleted_at IS NULL';
    const params = [];

    if (status) { query += ' AND s.status = ?'; params.push(status); }
    if (search) {
      query += ' AND (s.first_name LIKE ? OR s.last_name LIKE ? OR s.email LIKE ? OR s.student_id LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    const countQuery = query.replace('SELECT s.*', 'SELECT COUNT(*) as total');
    const total = db.prepare(countQuery).get(...params).total;

    query += ' ORDER BY s.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, (page - 1) * limit);

    const students = db.prepare(query).all(...params);
    return { students, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  static getCount() {
    const db = getDb();
    return db.prepare('SELECT COUNT(*) as count FROM students WHERE deleted_at IS NULL').get().count;
  }

  static delete(id) {
    const db = getDb();
    const { permanentlyDeleteStudent } = require('../services/accountDeletionService');
    permanentlyDeleteStudent(db, id);
  }
}

module.exports = Student;
