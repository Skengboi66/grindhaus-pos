// Supabase connection for the GrindHaus POS.
// Both values are public by design: the database's security rules (RLS in supabase/schema.sql)
// decide who can read or change anything. Never put the service_role key here.
// Find them in Supabase: Project Settings → API (or Data API).
window.GRINDHAUS_CONFIG = {
  supabaseUrl: 'https://owafznbupufvymtnizew.supabase.co',
  supabaseAnonKey: 'sb_publishable_IoYt1T3Qd73_XXJk3USkuA_fJ75sL9_'  // publishable key: safe to be public
};
