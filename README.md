# SIDA HUB Dashboard

Dashboard โครงการสีดา (Master Schedule / CPM / Forecast / Payment / ติดตามงาน) ที่ใช้ **Google Sheet เป็นฐานข้อมูล** และรันบน **Vercel**

- เปิดหน้าเว็บ → ดึงข้อมูลล่าสุดจากชีท `Gantt_โครงการสีดา`
- แก้ข้อมูลบนเว็บ → บันทึกลงชีทอัตโนมัติภายใน ~1 วินาที (ดูสถานะที่ปุ่มมุมขวาบน)
- แก้ในชีทโดยตรงก็ได้ → กดปุ่ม **โหลดจากชีท** หรือสลับกลับมาที่แท็บเบราว์เซอร์ (รีเฟรชเองทุก 1 นาทีเมื่อกลับมาที่หน้า)

## ข้อมูลไปเก็บที่ไหน

| ข้อมูลบนเว็บ | แท็บในชีท | วิธีเขียน |
|---|---|---|
| กิจกรรม: ชื่อ, ผู้รับผิดชอบ, งบ (เขียนลง `2 Week Target` ด้วยถ้างานนั้นมีแถวอยู่), วันเริ่ม, จำนวนวัน, % คืบหน้า, Critical, รายละเอียด, หมายเหตุ | `Gantt` | เขียน **เฉพาะช่องที่ไม่ใช่สูตร** — วันสิ้นสุด, ยอดรวมกลุ่ม, ตาราง Gantt รายสัปดาห์ ยังเป็นสูตรเดิม |
| เพิ่ม/ลบกิจกรรม | `Gantt` | แทรกแถวท้ายกลุ่ม (คัดลอกสูตรจากแถวบน) และแก้ช่วงสูตรของหัวกลุ่มให้อัตโนมัติ |
| Predecessor แบบ CPM, Long-lead, วันเริ่มกำหนดเอง (กรณีช่องวันเริ่มเป็นสูตร) | `HUB_Task_Control` (คอลัมน์ `cpmPred`, `longLead`, `fixStart`) | เพิ่มคอลัมน์ให้เองครั้งแรก |
| Weekly Log | `HUB_Weekly_Log` | อ้างอิงด้วย `requestId`, เพิ่ม `revision` ทุกครั้งที่แก้ |
| 2 Week Target | `2 Week Target` | อ้างอิงด้วยรหัสงาน, งานใหม่แทรกใต้หัวกลุ่ม |
| VAT / Advance / Retention / ชื่อโครงการ / งบรวม | `HUB_Project_Settings` | key/value และเพิ่ม `revision` ทุกครั้งที่บันทึก |
| Payment (IPC) | `HUB_Payments` | สร้างแท็บให้อัตโนมัติ |
| บันทึกการประชุมติดตามงาน (แท็บ ประชุม) | `HUB_Meetings` | สร้างแท็บให้อัตโนมัติ · 1 แถว = 1 ครั้ง เก็บเป็น JSON แบ่งคอลัมน์ `json1`–`json6` (รวมได้ราว 270,000 ตัวอักษรต่อครั้ง); Template วาระเก็บใน `HUB_App_State` |
| Baseline, แผนงบ, ค่าที่ปรับเอง (Cash/Actual), สถานะ Long-lead ฯลฯ | `HUB_App_State` | สร้างแท็บให้อัตโนมัติ เก็บเป็น JSON |

ค่าที่เป็นของแต่ละเครื่อง (แท็บที่เปิดอยู่, มุมมอง, Cut-Off Date, VAT on/off) เก็บในเบราว์เซอร์ ไม่เขียนลงชีท

> **วันเริ่มในชีท Gantt:** ถ้าเป็น *ตัวเลขวันที่* = วันเริ่มที่กำหนดเอง เว็บจะใช้ค่านั้น · ถ้าเป็น *สูตร* = เว็บคำนวณจาก Predecessor (CPM) เอง ปี พ.ศ. ที่พิมพ์ลงเซลล์ (เช่น 2569) เว็บแปลงเป็น ค.ศ. ให้ และจะเขียนกลับเป็น ค.ศ. เมื่อแก้วันนั้นบนเว็บ

## ติดตั้ง (ทำครั้งเดียว)

### 1. สร้าง Service Account ใน Google Cloud
1. เข้า <https://console.cloud.google.com/> → สร้าง Project ใหม่ (เช่น `sida-dashboard`)
2. เมนู **APIs & Services → Library** → ค้นหา **Google Sheets API** → **Enable**
3. เมนู **IAM & Admin → Service Accounts** → **Create service account** ตั้งชื่อ `sida-dashboard` → Done (ไม่ต้องให้ Role)
4. คลิก Service Account ที่สร้าง → แท็บ **Keys** → **Add key → Create new key → JSON** → ไฟล์ .json จะดาวน์โหลดลงเครื่อง (**ห้ามอัปโหลดขึ้น GitHub**)

### 2. แชร์ชีทให้ Service Account
เปิดชีท `Gantt_โครงการสีดา` → **Share** → ใส่อีเมล `client_email` ในไฟล์ JSON (ลงท้าย `@...iam.gserviceaccount.com`) → สิทธิ์ **Editor**

### 3. Deploy บน Vercel
1. <https://vercel.com/new> → **Import** repo `hihydraa/sida-hub-dashboard` (Framework Preset: **Other**, ไม่ต้องตั้ง Build Command)
2. **Environment Variables** ใส่:

| ชื่อ | ค่า |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | `client_email` จากไฟล์ JSON |
| `GOOGLE_PRIVATE_KEY` | `private_key` จากไฟล์ JSON ทั้งก้อน (รวม `-----BEGIN PRIVATE KEY-----` … `-----END PRIVATE KEY-----\n`) |
| `SHEET_ID` | `1YfD_HAigONBR2cI8IsxSRkr_mzJJ9wSCM2ow0wHLJ08` (ไม่ใส่ก็ได้ ใช้ค่านี้เป็นค่าเริ่มต้น) |
| `EDIT_KEY` | *(ไม่บังคับ)* ถ้าใส่ ผู้ใช้ต้องกรอกรหัสนี้ก่อนบันทึก — เว้นว่าง = ใครมีลิงก์ก็แก้ได้ |

3. **Deploy** → เปิดลิงก์ ถ้าปุ่มมุมขวาบนขึ้น **"เชื่อม Google Sheet แล้ว"** แสดงว่าใช้งานได้

ครั้งแรกที่เปิด เว็บจะเขียนข้อมูลตั้งต้นที่ชีทยังไม่มี: คอลัมน์ `cpmPred` ใน `HUB_Task_Control`, แท็บ `HUB_App_State` และ `HUB_Payments` และคัดลอกงบรายกิจกรรมจากคอลัมน์ "งบประมาณ" ของ `2 Week Target` ลงคอลัมน์ D (งบประมาณ) ของ `Gantt` ที่ยังว่าง — ช่องอื่นของ `Gantt` ไม่ถูกแตะ

## ข้อควรระวัง
- **ลิงก์เป็นสาธารณะ**: ถ้าไม่ตั้ง `EDIT_KEY` ใครที่มีลิงก์สามารถแก้ข้อมูลในชีทได้ แนะนำให้เปิด **Version history** ของ Google Sheet (File → Version history) เพื่อย้อนกลับได้ถ้าแก้ผิด
- ถ้าแก้ช่องเดียวกันพร้อมกันหลายคน ค่าที่บันทึกทีหลังจะทับค่าก่อนหน้า (เว็บส่งเฉพาะช่องที่เปลี่ยน คนที่แก้คนละช่องไม่ทับกัน)
- อย่าเปลี่ยนชื่อแท็บ หรือย้ายคอลัมน์ A–L ของแท็บ `Gantt` (รหัส, งาน, ผู้รับผิดชอบ, งบ, ลำดับก่อนหน้า, เริ่ม, วัน, สิ้นสุด, %, Critical, รายละเอียด, หมายเหตุ)
- หัวกลุ่มในชีท Gantt คือแถวที่คอลัมน์ A เป็นตัวอักษรล้วน (A, B, C …)

## พัฒนาบนเครื่อง
```bash
npm install
npm run dev     # http://localhost:3000 ใช้ชีทจำลองในหน่วยความจำ (ไม่แตะชีทจริง)
npm test        # ทดสอบ API กับชีทจำลอง
```
ทดสอบกับชีทจริง: ใส่ค่าใน `.env` (ดู `.env.example`) แล้วรัน `USE_REAL_SHEET=1 node --env-file=.env test/dev-server.js`

## โครงสร้าง
```
index.html          หน้า Dashboard ทั้งหมด (Tailwind/Chart.js/Lucide จาก CDN)
api/data.js         GET  /api/data  อ่านทุกแท็บจากชีท
api/save.js         POST /api/save  เขียนเฉพาะส่วนที่เปลี่ยน
api/_lib/sheets.js  Google Sheets REST client + ตัวแปลงค่า
test/               ชีทจำลอง, dev server, tests
```
