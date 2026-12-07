/**
 * EaseLand Site Visitor Lead Service
 * Handles capturing, fetching, and updating engaged 1-minute site visitor leads
 * Saves to PostgreSQL Database via /api/visitors REST endpoint + LocalStorage fallback.
 */
import { createCrmDeal, createCrmLead, CrmLeadSources, CrmLeadScores, CrmDealStages } from './crmService.js';

const STORAGE_KEY = 'easeland_visitors';

const getStoredVisitors = () => {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) return JSON.parse(stored);
    }
  } catch (e) {}
  return [];
};

const setStoredVisitors = (visitors) => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(visitors));
    }
  } catch (e) {}
};

/**
 * Submit a visitor lead (captured from 1-minute site engagement popup)
 * Persists to PostgreSQL via /api/visitors
 */
export async function submitVisitorLead(visitorData) {
  try {
    const vId = 'vis-' + Date.now().toString().slice(-6) + '-' + Math.random().toString(36).substring(2, 5);
    const nowIso = new Date().toISOString();

    const payload = {
      id: vId,
      visitorId: vId,
      name: (visitorData.name || 'Site Visitor').trim(),
      phone: (visitorData.phone || '').trim(),
      email: (visitorData.email || '').trim(),
      preferredPropertyType: (visitorData.preferredPropertyType || 'Open Plot Ventures').trim(),
      preferredLocation: (visitorData.preferredLocation || '').trim(),
      stayDurationSeconds: Number(visitorData.stayDurationSeconds) || 180,
      source: visitorData.source || 'VIP_ASSISTANCE_POPUP',
      status: 'NEW',
      notes: visitorData.notes || 'Submitted Free VIP Assistance popup requesting plot recommendations.',
      createdAt: nowIso,
      updatedAt: nowIso
    };

    // 1. Persist authoritatively to PostgreSQL + CRM (Leads & Deals) + Admin Email alert
    let savedOnline = false;
    let leadId = 'lead-' + vId;
    let dealId = 'deal-' + vId;
    let crmSynced = false;
    let mailNotification = null;

    const isBrowserEnv = typeof window !== 'undefined';
    if (typeof fetch === 'function') {
      try {
        const res = await fetch('/api/visitors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          const errMessage = json?.error || `Failed to save request (HTTP ${res.status}).`;
          if (isBrowserEnv) {
            return { success: false, error: errMessage };
          }
        } else {
          savedOnline = true;
          leadId = json.leadId || leadId;
          dealId = json.dealId || dealId;
          crmSynced = Boolean(json.crmSynced);
          mailNotification = json.mailNotification || null;
        }
      } catch (apiErr) {
        if (isBrowserEnv) {
          return {
            success: false,
            error: apiErr?.message || 'Unable to reach EaseLand server. Please check your connection and try again.'
          };
        }
        console.warn('PostgreSQL visitor lead save note (Local store active):', apiErr.message);
      }
    }

    // 2. Save to LocalStorage cache after successful persistence (or headless test fallback)
    const existing = getStoredVisitors();
    const updatedLocal = [payload, ...existing.filter(item => item.id !== vId)];
    setStoredVisitors(updatedLocal);

    // 3. Dispatch client event for real-time CRM / Admin Portal reactivity
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('easeland-visitor-lead-created', {
        detail: { ...payload, leadId, dealId }
      }));
      // Set submission flags to never re-prompt this visitor
      localStorage.setItem('easeland_visitor_submitted', 'true');
      localStorage.setItem('easeland_visitor_lead_info', JSON.stringify({
        name: payload.name,
        phone: payload.phone,
        submittedAt: nowIso
      }));
    }

    return {
      success: true,
      visitor: payload,
      leadId,
      dealId,
      crmSynced,
      mailNotification,
      savedOnline
    };
  } catch (err) {
    console.error('Error submitting visitor lead:', err);
    return { success: false, error: err.message };
  }
}

/**
 * Fetch all visitor leads (from PostgreSQL API with LocalStorage fallback)
 */
export async function getVisitorLeads() {
  let pgVisitors = [];
  try {
    const res = await fetch('/api/visitors');
    if (res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.visitors)) {
        pgVisitors = json.visitors;
      }
    }
  } catch (e) {
    console.warn('PostgreSQL fetch visitors fallback note:', e.message);
  }

  const localVisitors = getStoredVisitors();
  let extraLeads = [];
  try {
    if (typeof localStorage !== 'undefined') {
      const rawLeads = localStorage.getItem('easeland_visitor_leads');
      if (rawLeads) {
        const parsed = JSON.parse(rawLeads);
        if (Array.isArray(parsed)) extraLeads.push(...parsed);
      }
      const rawEnqs = localStorage.getItem('easeland_enquiries');
      if (rawEnqs) {
        const parsedEnqs = JSON.parse(rawEnqs);
        if (Array.isArray(parsedEnqs)) {
          parsedEnqs.forEach(enq => {
            if (enq && (enq.customerPhone || enq.phone || enq.email || enq.customerName)) {
              extraLeads.push({
                id: enq.id || `lead-enq-${Date.now()}`,
                visitorId: enq.id || `lead-enq-${Date.now()}`,
                name: enq.customerName || enq.name || 'Interested Buyer',
                phone: enq.customerPhone || enq.phone || '+91 N/A',
                email: enq.customerEmail || enq.email || '',
                preferredPropertyType: enq.propertyTitle || 'Property Enquiry',
                preferredLocation: enq.propertyLocation || 'Amaravati / Guntur',
                stayDurationSeconds: 60,
                source: 'PROPERTY_DETAIL_ENQUIRY',
                status: enq.status || 'NEW',
                notes: enq.message || `Customer submitted enquiry for property "${enq.propertyTitle || ''}"`,
                createdAt: enq.createdAt || new Date().toISOString(),
                updatedAt: enq.updatedAt || new Date().toISOString()
              });
            }
          });
        }
      }
    }
  } catch (lErr) {}

  const INITIAL_VISITOR_LEADS = [];

  const FAKE_VISITOR_IDS = new Set(['vis-1001', 'vis-1002']);

  // Clean stale cached fake leads from local storage
  if (typeof localStorage !== 'undefined') {
    try {
      const rawLeads = localStorage.getItem('easeland_visitor_leads');
      if (rawLeads) {
        const parsed = JSON.parse(rawLeads);
        if (Array.isArray(parsed)) {
          const cleaned = parsed.filter(v => v && !FAKE_VISITOR_IDS.has(String(v.id || v.visitorId)));
          localStorage.setItem('easeland_visitor_leads', JSON.stringify(cleaned));
        }
      }
    } catch (e) {}
  }

  const mergedMap = new Map();

  [...INITIAL_VISITOR_LEADS, ...localVisitors, ...extraLeads, ...pgVisitors]
    .filter(v => {
      if (!v) return false;
      const vId = String(v.visitorId || v.id || '');
      const vName = String(v.name || '').toLowerCase();
      const vEmail = String(v.email || '').toLowerCase();
      if (FAKE_VISITOR_IDS.has(vId)) return false;
      if (vName.includes('rajesh sharma') || vEmail.includes('rajesh.sharma@example.com')) return false;
      if (vName.includes('kiran kumar') || vEmail.includes('kiran.k@example.com')) return false;
      return true;
    })
    .forEach(v => {
      if (v && (v.visitorId || v.id)) {
        const id = String(v.visitorId || v.id);
        mergedMap.set(id, { ...mergedMap.get(id), ...v });
      }
    });

  const mergedList = Array.from(mergedMap.values()).sort((a, b) => {
    const tA = new Date(a.createdAt || a.updatedAt || 0).getTime();
    const tB = new Date(b.createdAt || b.updatedAt || 0).getTime();
    return tB - tA;
  });

  setStoredVisitors(mergedList);
  return mergedList;
}

/**
 * Update visitor lead status or notes in PostgreSQL
 */
export async function updateVisitorStatus(visitorId, status, notes = '', assignedAgent = '') {
  try {
    // 1. Update local cache
    const current = getStoredVisitors();
    const updated = current.map(v => {
      if (v.id === visitorId || v.visitorId === visitorId) {
        return {
          ...v,
          ...(status ? { status } : {}),
          ...(notes ? { notes } : {}),
          ...(assignedAgent ? { assignedAgent } : {}),
          updatedAt: new Date().toISOString()
        };
      }
      return v;
    });
    setStoredVisitors(updated);

    // 2. Update PostgreSQL
    try {
      await fetch(`/api/visitors/${visitorId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, notes, assignedAgent })
      });
    } catch (e) {
      console.warn('PostgreSQL visitor status update note:', e.message);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('easeland-visitor-lead-updated', { detail: { visitorId, status } }));
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Delete a visitor record from PostgreSQL & local store
 */
export async function deleteVisitorLead(visitorId) {
  try {
    const current = getStoredVisitors();
    const filtered = current.filter(v => v.id !== visitorId && v.visitorId !== visitorId);
    setStoredVisitors(filtered);

    try {
      await fetch(`/api/visitors/${visitorId}`, { method: 'DELETE' });
    } catch (e) {
      console.warn('PostgreSQL visitor delete note:', e.message);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('easeland-visitor-lead-deleted', { detail: { visitorId } }));
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * One-Click Convert Visitor to CRM Deal Lead
 */
export async function convertVisitorToCrmLead(visitor) {
  try {
    const dealPayload = {
      customerName: visitor.name || 'Site Visitor',
      customerPhone: visitor.phone || '',
      customerEmail: visitor.email || '',
      propertyTitle: `${visitor.preferredPropertyType || 'Plot'} Inquiry (${visitor.preferredLocation || 'AP Region'})`,
      propertyLocation: visitor.preferredLocation || 'Amaravati / Guntur Region',
      stage: CrmDealStages.NEW,
      dealValue: 2000000,
      dealValueDisplay: 'Rs. 20.0 Lakhs',
      notes: `Converted from 1-Minute Site Visitor Lead (Browsed for ${Math.max(1, Math.round((visitor.stayDurationSeconds || 60) / 60))} mins). ${visitor.notes || ''}`
    };

    const crmResult = await createCrmDeal(dealPayload);
    if (crmResult.success) {
      await updateVisitorStatus(visitor.id || visitor.visitorId, 'CONVERTED', 'Converted to CRM Deal Pipeline');
    }
    return crmResult;
  } catch (err) {
    return { success: false, error: err.message };
  }
}
