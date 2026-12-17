import { config } from 'dotenv';
import postgres from 'postgres';

config({ path: '.env.local', quiet: true });

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL');
  const sql = postgres(url, { max: 1, connect_timeout: 5 });
  try {
    await sql.begin('read only', async (tx) => {
      const columns = await tx`
        SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'storage_key'
          AND data_type = 'text' AND is_nullable = 'YES'
          AND table_name IN ('chat_messages', 'media_files')
      `;
      const missing = ['chat_messages', 'media_files'].filter(
        (table) => !columns.some((column) => column.table_name === table),
      );
      if (missing.length) {
        console.error('คอลัมน์ storage_key ขาดหรือชนิดไม่ตรงใน', missing.join(', '));
        process.exitCode = 1;
        return;
      }
      await tx`SELECT (storage_key IS NOT NULL OR media_url IS NOT NULL)
               FROM public.chat_messages LIMIT 0`;
      console.log('ตรวจ schema ประวัติแชทผ่าน');
    });
  } finally {
    await sql.end();
  }
}

void main().catch((error: { code?: string }) => {
  console.error('ตรวจ schema ประวัติแชทไม่สำเร็จ', error.code ?? '');
  process.exitCode = 1;
});
