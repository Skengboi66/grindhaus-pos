// Supabase connection for the GrindHaus POS.
// Both values are public by design: the database's security rules (RLS in supabase/schema.sql)
// decide who can read or change anything. Never put the service_role key here.
// Find them in Supabase: Project Settings → API (or Data API).
window.GRINDHAUS_CONFIG = {
  supabaseUrl: '',      // e.g. 'https://abcdefghijkl.supabase.co'
  supabaseAnonKey: ''   // the "anon public" key, or the newer "publishable" key (sb_publishable_…)
};
