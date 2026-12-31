// Explicit human approval for low-risk family-confirmed name edits.
// The database is authoritative for every eligibility and permission check.
const LABELS = { given_names:'Given name(s)', birth_surname:'Birth / maiden surname', current_surname:'Current surname', preferred_name:'Known as' };
const ALLOWED = Object.keys(LABELS);
const ELIGIBLE = new Set(['family_supplied','unresolved','hypothesis','probable']);
const PROTECTED = new Set(['documented','strong']);
const NAME_CLAIMS = new Set(['name','name_variant','known_as','identity_link','identity_resolution','negative_identity']);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const display = (value) => value == null || value === '' ? 'Not recorded' : String(value);

export async function explainEdgeError(error) {
  const response = error?.context;
  if (!response || typeof response.json !== 'function') return error instanceof Error ? error : new Error(error?.message || 'Review service could not be reached.');
  let detail = '';
  try {
    const body = await response.json();
    detail = typeof body?.error === 'string' ? body.error : typeof body?.error?.message === 'string' ? body.error.message : typeof body?.message === 'string' ? body.message : '';
  } catch { /* fall back to HTTP status */ }
  detail = detail.replace(/\bsk-[A-Za-z0-9_*-]+/g, '[redacted API key]').replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]').slice(0,500).trim();
  const status = Number(response.status);
  return new Error((Number.isFinite(status) ? 'HTTP ' + status : 'Review service error') + ': ' + (detail || error?.message || 'Request failed'));
}

export function eligibleNameRows(change, person, claims = [], hasAIReview = false) {
  if (!change || change.status !== 'pending' || change.change_type !== 'edit_person' || hasAIReview || !person?.is_active || !ELIGIBLE.has(person.source_status)) return [];
  if (!change.base_updated_at || new Date(change.base_updated_at).getTime() !== new Date(person.updated_at).getTime()) return [];
  if (claims.some(c => c.canonical && PROTECTED.has(c.evidence_status) && NAME_CLAIMS.has(c.claim_type))) return [];
  const after = change.payload?.after || {};
  return ALLOWED.filter(key => {
    if (key === 'preferred_name' && PROTECTED.has(person.preferred_name_status)) return false;
    return typeof after[key] === 'string' && after[key].trim().length > 0 && after[key].trim().length <= 200 && after[key].trim() !== (person[key] ?? '');
  }).map(key => ({key,label:LABELS[key],current:person[key],proposed:after[key].trim()}));
}

function installStyles() {
  if (document.getElementById('manualNameApprovalStyles')) return;
  const style = document.createElement('style');
  style.id = 'manualNameApprovalStyles';
  style.textContent = '.manual-name-approval{margin:12px 0;padding:12px;border:1px solid #c9b79f;border-radius:12px;background:#fffdf8;font:0.88rem/1.5 system-ui,sans-serif}.manual-name-approval summary{font-weight:700;cursor:pointer;padding:4px 0}.manual-name-approval p{margin:7px 0}.manual-name-approval .manual-name-field{display:grid!important;grid-template-columns:auto 1fr!important;gap:9px;align-items:start;border:1px solid #e0d5c5;border-radius:9px;background:white;padding:9px;margin:7px 0}.manual-name-field input{width:auto!important;margin-top:4px}.manual-name-field span{display:grid;gap:2px}.manual-name-field small{color:#635b52}.manual-name-approval textarea{width:100%;box-sizing:border-box;margin-top:5px}.manual-name-approval .button{width:100%;margin:7px 0}.manual-name-approval [data-manual-message]{font-weight:650}.manual-name-approval .error{color:#8a3e36}.manual-name-approval .success{color:#3e6b48}';
  document.head.appendChild(style);
}

export async function mountManualNameApproval({supabase,anchor,changeSetId,onApproved,stillCurrent = () => true}) {
  if (!anchor?.isConnected || !changeSetId || anchor.dataset.manualNameMounted === changeSetId) return;
  anchor.dataset.manualNameMounted = changeSetId;
  // Check actual administrator identity and the exact live proposal before showing anything.
  try {
    const {data:userData,error:userError} = await supabase.auth.getUser();
    if (userError || !userData?.user?.id) return;
    const {data:profile,error:profileError} = await supabase.from('app_users').select('role,status').eq('user_id',userData.user.id).maybeSingle();
    if (profileError || profile?.role !== 'admin' || profile?.status !== 'approved') return;
    const {data:change,error:changeError} = await supabase.from('tree_change_sets').select('id,target_person_id,change_type,status,payload,base_updated_at').eq('id',changeSetId).maybeSingle();
    if (changeError || !change || change.change_type !== 'edit_person' || change.status !== 'pending') return;
    const [target,claims,reviews] = await Promise.all([
      supabase.from('people').select('id,is_active,source_status,preferred_name_status,given_names,surname,birth_surname,current_surname,preferred_name,updated_at').eq('id',change.target_person_id).maybeSingle(),
      supabase.from('genealogy_claims').select('claim_type,canonical,evidence_status').eq('person_id',change.target_person_id),
      supabase.from('tree_change_ai_reviews').select('id').eq('change_set_id',changeSetId).in('status',['reviewed','approved']).limit(1),
    ]);
    if (target.error || claims.error || reviews.error || !anchor.isConnected || !stillCurrent()) return;
    const rows = eligibleNameRows(change,target.data,claims.data || [],Boolean(reviews.data?.length));
    if (!rows.length) return;
    installStyles();
    const section = document.createElement('details');
    section.className = 'manual-name-approval';
    section.innerHTML = '<summary>Review names manually</summary><p>Use this only when you have confirmed the names independently. Intelligent review is not required for these selected name fields; other proposed changes will not be applied. The reason and original names remain in the audit record.</p>' +
      rows.map(r => '<label class="manual-name-field"><input type="checkbox" data-manual-field="' + esc(r.key) + '"><span><strong>' + esc(r.label) + '</strong><small>Current: ' + esc(display(r.current)) + '</small><b>Proposed: ' + esc(r.proposed) + '</b></span></label>').join('') +
      '<label>Reason / family evidence (required)<textarea rows="3" maxlength="2000" data-manual-reason placeholder="e.g. Checked these names with a close family member"></textarea></label><button class="button secondary" type="button" data-manual-apply>Approve selected names manually</button><p data-manual-message role="status" aria-live="polite"></p>';
    anchor.insertAdjacentElement('beforebegin',section);
    const button = section.querySelector('[data-manual-apply]');
    const message = section.querySelector('[data-manual-message]');
    button.addEventListener('click', async () => {
      if (!stillCurrent() || !section.isConnected) return;
      const fields = [...section.querySelectorAll('[data-manual-field]:checked')].map(input => input.dataset.manualField);
      const reason = section.querySelector('[data-manual-reason]').value.trim();
      if (!fields.length || reason.length < 8) {
        message.className='error'; message.textContent='Select the confirmed name fields and record a brief reason (at least 8 characters).'; return;
      }
      button.disabled=true; button.textContent='Applying confirmed names...'; message.className=''; message.textContent='';
      try {
        const {data,error} = await supabase.rpc('approve_family_name_correction',{p_change_set_id:changeSetId,p_selected_fields:fields,p_reason:reason});
        if (error) throw error;
        if (data?.status !== 'approved') throw new Error('Approval was not confirmed. Reload the pending queue before trying again.');
        message.className='success'; message.textContent='Approved. Only the selected names were applied; other proposed changes were left untouched.';
        section.querySelectorAll('input,textarea,button').forEach(el=>{el.disabled=true;});
        if (stillCurrent()) onApproved?.(data);
      } catch (error) {
        message.className='error'; message.textContent=error?.message || 'Unable to approve the names. Reload and try again.';
        button.disabled=false; button.textContent='Approve selected names manually';
      }
    });
  } catch { /* The backend remains authoritative; unavailable manual context never opens approval. */ }
}
