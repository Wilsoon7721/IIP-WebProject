// Inserts or updates permissions on register
export const register = async () => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const [{ neon }, { PERMISSIONS }] = await Promise.all([import('@neondatabase/serverless'), import('@/lib/permission-nodes')]);
  const sql = neon(process.env.DATABASE_URL);
  try {
    await sql`INSERT INTO auth.permissions (action_name, description) SELECT * FROM unnest(${Object.keys(PERMISSIONS)}::varchar[], ${
      Object.values(PERMISSIONS)
    }::text[]) ON CONFLICT (action_name) DO UPDATE SET description = EXCLUDED.description WHERE auth.permissions.description IS DISTINCT FROM EXCLUDED.description`;
    console.info(`Registered ${Object.keys(PERMISSIONS).length} permission nodes`);
  } catch (error) {
    console.error('Could not register permissions:', error);
  }
};
