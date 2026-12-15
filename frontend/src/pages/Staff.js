import React, { useRef, useState } from "react";
import { API_URL } from "../lib/apiUrl";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import { Layout } from "../components/Layout";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { getApiErrorMessage } from "../lib/apiErrors";
import {
  formatCurrency,
  getDefaultPermissionsForRole,
  normalizeStaffBio,
  PERMISSION_LABELS,
  STAFF_BIO_REQUIRED_FIELDS,
  STAFF_PERMISSION_KEYS,
  STAFF_ROLE_OPTIONS,
} from "../lib/pos";
import { useUi } from "../contexts/UiContext";
import { useAutoRefresh } from "../hooks/useAutoRefresh";


const createDefaultForm = () => ({
  name: "",
  email: "",
  phone: "",
  password: "",
  role: "Cashier",
  permissions: getDefaultPermissionsForRole("Cashier"),
  assigned_outlet_ids: [],
  active: true,
  bio: normalizeStaffBio(),
});

const buildFormFromMember = (member) => ({
  name: member.name,
  email: member.email,
  phone: member.phone || "",
  password: "",
  role: member.role || "Cashier",
  permissions: member.permissions || ["billing", "bills"],
  assigned_outlet_ids: member.assigned_outlet_ids || [],
  active: member.active ?? true,
  bio: normalizeStaffBio(member.bio),
});


const normalizePhone = (value) => {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(-10);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(-10);
  return digits;
};

const sanitizeTenDigitPhoneInput = (value) => normalizePhone(value).slice(0, 10);

const hasDuplicateContactNumbers = (form) => {
  const numbers = [
    normalizePhone(form.phone),
    normalizePhone(form.bio?.emergency_contact_phone),
    normalizePhone(form.bio?.emergency_contact_phone_2),
  ].filter(Boolean);
  return numbers.length !== new Set(numbers).size;
};

const BioFields = ({ form, setForm }) => {
  const updateBio = (key, value) => {
    setForm((current) => ({ ...current, bio: { ...current.bio, [key]: value } }));
  };

  return (
    <>
      <div className="cf-section-title">Complete Bio</div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Employee Code</label>
          <input className="cf-input" required value={form.bio.employee_code} onChange={(event) => updateBio("employee_code", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>Joining Date</label>
          <input className="cf-input" required type="date" value={form.bio.joining_date} onChange={(event) => updateBio("joining_date", event.target.value)} />
        </div>
      </div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Date of Birth</label>
          <input className="cf-input" required type="date" value={form.bio.date_of_birth} onChange={(event) => updateBio("date_of_birth", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>Gender</label>
          <select className="cf-select" required value={form.bio.gender} onChange={(event) => updateBio("gender", event.target.value)}>
            <option value="">Select gender</option>
            <option value="Male">Male</option>
            <option value="Female">Female</option>
            <option value="Other">Other</option>
          </select>
        </div>
      </div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Emergency Contact Name</label>
          <input className="cf-input" required value={form.bio.emergency_contact_name} onChange={(event) => updateBio("emergency_contact_name", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>Emergency Contact Phone</label>
          <input className="cf-input" inputMode="numeric" maxLength={10} required value={form.bio.emergency_contact_phone} onChange={(event) => updateBio("emergency_contact_phone", sanitizeTenDigitPhoneInput(event.target.value))} />
        </div>
      </div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Emergency Contact Name 2</label>
          <input className="cf-input" required value={form.bio.emergency_contact_name_2} onChange={(event) => updateBio("emergency_contact_name_2", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>Emergency Contact Phone 2</label>
          <input className="cf-input" inputMode="numeric" maxLength={10} required value={form.bio.emergency_contact_phone_2} onChange={(event) => updateBio("emergency_contact_phone_2", sanitizeTenDigitPhoneInput(event.target.value))} />
        </div>
      </div>
      <div className="cf-field">
        <label>Address</label>
        <textarea className="cf-textarea" required rows={3} value={form.bio.address} onChange={(event) => updateBio("address", event.target.value)} />
      </div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Education</label>
          <input className="cf-input" value={form.bio.education} onChange={(event) => updateBio("education", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>ID Number</label>
          <input className="cf-input" value={form.bio.id_number} onChange={(event) => updateBio("id_number", event.target.value)} />
        </div>
      </div>
      <div className="cf-grid-2">
        <div className="cf-field">
          <label>Shift Timing</label>
          <input className="cf-input" value={form.bio.shift_timing} onChange={(event) => updateBio("shift_timing", event.target.value)} />
        </div>
        <div className="cf-field">
          <label>Staff Phone</label>
          <input className="cf-input" inputMode="numeric" maxLength={10} value={form.phone} onChange={(event) => setForm((current) => ({ ...current, phone: sanitizeTenDigitPhoneInput(event.target.value) }))} />
        </div>
      </div>
      <div className="cf-field">
        <label>Notes</label>
        <textarea className="cf-textarea" rows={3} value={form.bio.notes} onChange={(event) => updateBio("notes", event.target.value)} />
      </div>
      <div style={{ color: "var(--cf-text-3)", fontSize: 12 }}>
        Required for profile completion: {STAFF_BIO_REQUIRED_FIELDS.join(", ").replaceAll("_", " ")}.
      </div>
    </>
  );
};

export const Staff = () => {
  const { settings } = useUi();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [staff, setStaff] = useState([]);
  const [staffQuery, setStaffQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [outlets, setOutlets] = useState([]);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showInviteDialog, setShowInviteDialog] = useState(false);
  const [editingStaff, setEditingStaff] = useState(null);
  const [formData, setFormData] = useState(createDefaultForm);
  const [inviteForm, setInviteForm] = useState({ email: "", role: "Cashier" });
  const [inviteResult, setInviteResult] = useState(null);
  const [editForm, setEditForm] = useState(createDefaultForm);
  const [addFormError, setAddFormError] = useState("");
  const [inviteFormError, setInviteFormError] = useState("");
  const [editFormError, setEditFormError] = useState("");
  const hasLoadedStaffRef = useRef(false);

  const fetchData = async () => {
    try {
      const [staffResponse, outletsResponse] = await Promise.all([
        axios.get(`${API_URL}/api/staff`, { withCredentials: true }),
        axios.get(`${API_URL}/api/outlets`, { withCredentials: true }),
      ]);
      const nextStaff = staffResponse.data || [];
      setStaff(nextStaff);
      setOutlets(outletsResponse.data || []);
      hasLoadedStaffRef.current = true;
    } catch (error) {
      if (!hasLoadedStaffRef.current) {
        toast.error(error.response?.data?.detail || "Failed to load staff rights");
      }
    } finally {
      setLoading(false);
    }
  };

  useAutoRefresh(fetchData);

  const togglePermission = (permission, editing = false) => {
    const form = editing ? editForm : formData;
    const setForm = editing ? setEditForm : setFormData;
    const nextPermissions = form.permissions.includes(permission)
      ? form.permissions.filter((item) => item !== permission)
      : [...form.permissions, permission];
    setForm({ ...form, permissions: nextPermissions });
  };

  const toggleOutlet = (outletId, editing = false) => {
    const form = editing ? editForm : formData;
    const setForm = editing ? setEditForm : setFormData;
    const nextOutlets = form.assigned_outlet_ids.includes(outletId)
      ? form.assigned_outlet_ids.filter((item) => item !== outletId)
      : [...form.assigned_outlet_ids, outletId];
    setForm({ ...form, assigned_outlet_ids: nextOutlets });
  };

  const applyRoleDefaults = (role, editing = false) => {
    const setForm = editing ? setEditForm : setFormData;
    setForm((current) => ({
      ...current,
      role,
      permissions: getDefaultPermissionsForRole(role),
      assigned_outlet_ids: role === "Owner" ? [] : current.assigned_outlet_ids,
    }));
  };

  const openEdit = (member) => {
    setEditingStaff(member);
    setEditForm(buildFormFromMember(member));
    setEditFormError("");
  };

  const addStaff = async (event) => {
    event.preventDefault();
    setAddFormError("");
    if (normalizePhone(formData.phone).length && normalizePhone(formData.phone).length !== 10) {
      setAddFormError("Staff phone must be exactly 10 digits");
      return;
    }
    if (normalizePhone(formData.bio?.emergency_contact_phone).length !== 10) {
      setAddFormError("Emergency contact phone 1 must be exactly 10 digits");
      return;
    }
    if (normalizePhone(formData.bio?.emergency_contact_phone_2).length !== 10) {
      setAddFormError("Emergency contact phone 2 must be exactly 10 digits");
      return;
    }
    if (hasDuplicateContactNumbers(formData)) {
      setAddFormError("Staff phone, emergency contact 1, and emergency contact 2 must all be different");
      return;
    }
    try {
      await axios.post(
        `${API_URL}/api/staff`,
        {
          ...formData,
          phone: formData.phone || null,
          permissions: formData.role === "Owner" ? STAFF_PERMISSION_KEYS : formData.permissions,
          assigned_outlet_ids: formData.role === "Owner" ? [] : formData.assigned_outlet_ids,
          bio: normalizeStaffBio(formData.bio),
        },
        { withCredentials: true }
      );
      toast.success("Staff member added");
      setShowAddDialog(false);
      setFormData(createDefaultForm());
      setAddFormError("");
      fetchData();
    } catch (error) {
      setAddFormError(error.response?.data?.detail || "Unable to add staff");
    }
  };

  const createInvite = async (event) => {
    event.preventDefault();
    setInviteFormError("");
    setInviteResult(null);

    try {
      const response = await axios.post(
        `${API_URL}/api/auth/invites`,
        inviteForm,
        { withCredentials: true }
      );
      const data = response.data?.data || response.data;
      const inviteLink = `${window.location.origin}/invite/${data.invite_token}`;
      setInviteResult({ ...data, invite_link: inviteLink });
      toast.success("Staff invite created");
    } catch (error) {
      setInviteFormError(getApiErrorMessage(error, "Unable to create invite"));
    }
  };

  const saveEdit = async (event) => {
    event.preventDefault();
    setEditFormError("");
    if (normalizePhone(editForm.phone).length && normalizePhone(editForm.phone).length !== 10) {
      setEditFormError("Staff phone must be exactly 10 digits");
      return;
    }
    if (normalizePhone(editForm.bio?.emergency_contact_phone).length !== 10) {
      setEditFormError("Emergency contact phone 1 must be exactly 10 digits");
      return;
    }
    if (normalizePhone(editForm.bio?.emergency_contact_phone_2).length !== 10) {
      setEditFormError("Emergency contact phone 2 must be exactly 10 digits");
      return;
    }
    if (hasDuplicateContactNumbers(editForm)) {
      setEditFormError("Staff phone, emergency contact 1, and emergency contact 2 must all be different");
      return;
    }
    try {
      await axios.put(
        `${API_URL}/api/staff/${editingStaff.id}`,
        {
          name: editForm.name,
          phone: editForm.phone || null,
          role: editForm.role,
          permissions: editForm.role === "Owner" ? STAFF_PERMISSION_KEYS : editForm.permissions,
          assigned_outlet_ids: editForm.role === "Owner" ? [] : editForm.assigned_outlet_ids,
          active: editForm.active,
          bio: normalizeStaffBio(editForm.bio),
        },
        { withCredentials: true }
      );
      toast.success("Staff rights updated");
      setEditingStaff(null);
      setEditFormError("");
      fetchData();
    } catch (error) {
      setEditFormError(error.response?.data?.detail || "Unable to update staff");
    }
  };

  const toggleStaffActive = async (member) => {
    try {
      await axios.put(
        `${API_URL}/api/staff/${member.id}`,
        { active: !(member.active ?? true) },
        { withCredentials: true }
      );
      toast.success(`${member.name} is now ${member.active ? "inactive" : "active"}`);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Unable to update staff status");
    }
  };

  const renderPermissionGrid = (form, editing = false) => (
    <div className="cf-checkbox-row">
      {STAFF_PERMISSION_KEYS.map((permission) => (
        <label key={`${editing ? "edit" : "create"}-${permission}`}>
          <input
            checked={form.role === "Owner" || form.permissions.includes(permission)}
            disabled={form.role === "Owner"}
            onChange={() => togglePermission(permission, editing)}
            type="checkbox"
          />
          {PERMISSION_LABELS[permission]}
        </label>
      ))}
    </div>
  );

  const renderOutletGrid = (form, editing = false) => (
    <div className="cf-checkbox-row">
      {outlets.map((outlet) => (
        <label key={`${editing ? "edit-outlet" : "create-outlet"}-${outlet.id}`}>
          <input
            checked={form.assigned_outlet_ids.includes(outlet.id)}
            disabled={form.role === "Owner"}
            onChange={() => toggleOutlet(outlet.id, editing)}
            type="checkbox"
          />
          {outlet.name}
        </label>
      ))}
      {!outlets.length ? <span style={{ color: "var(--cf-text-3)" }}>Add outlets in Central Kitchen first.</span> : null}
    </div>
  );

  const staffRoles = [...new Set(staff.map((member) => member.role).filter(Boolean))];
  const visibleStaff = staff.filter((member) => (!roleFilter || member.role === roleFilter)
    && (!staffQuery.trim() || `${member.name} ${member.email} ${member.role}`.toLowerCase().includes(staffQuery.trim().toLowerCase())));

  if (loading) {
    return (
      <Layout title="Staff">
        <div className="cf-loading">
          <div className="cf-loading__inner">
            <div className="cf-loading__spinner" />
            <p>Loading staff rights...</p>
          </div>
        </div>
      </Layout>
    );
  }

  return (
    <Layout title="Staff">
      <div className="cf-page" data-testid="staff-page">
        <div className="cf-page__header">
          <div>
            <h1>Staff</h1>
            <p>Who works here, which screens they can open, and how they are doing.</p>
          </div>
          <div className="cf-page__header-actions">
            <button
              className="cf-btn cf-btn--secondary"
              onClick={() => {
                setInviteForm({ email: "", role: "Cashier" });
                setInviteResult(null);
                setInviteFormError("");
                setShowInviteDialog(true);
              }}
              type="button"
            >
              Invite by email
            </button>
            <button className="cf-btn cf-btn--primary" data-testid="add-staff-button" onClick={() => setShowAddDialog(true)} type="button">
              + Add staff
            </button>
          </div>
        </div>

        <div className="cf-metrics">
          <button className="cf-metric cf-metric--button" onClick={() => navigate("/staff/summary/team-members")} type="button">
            <div className="cf-metric__label">Team</div>
            <div className="cf-metric__value">{staff.length}</div>
            <div className="cf-metric__sub">People with a sign-in</div>
          </button>
          <button className="cf-metric cf-metric--button" onClick={() => navigate("/staff/summary/active-users")} type="button">
            <div className="cf-metric__label">Active</div>
            <div className="cf-metric__value">{staff.filter((member) => member.active).length}</div>
            <div className="cf-metric__sub">Can sign in today</div>
          </button>
          <button className="cf-metric cf-metric--button" onClick={() => navigate("/staff/summary/outlet-linked")} type="button">
            <div className="cf-metric__label">Assigned to an outlet</div>
            <div className="cf-metric__value">{staff.filter((member) => (member.assigned_outlet_ids || []).length).length}</div>
            <div className="cf-metric__sub">Only see their outlet</div>
          </button>
          <button className="cf-metric cf-metric--button" onClick={() => navigate("/staff/summary/tracked-sales")} type="button">
            <div className="cf-metric__label">Sales by staff</div>
            <div className="cf-metric__value">
              {formatCurrency(staff.reduce((sum, member) => sum + Number(member.performance?.total_sales || 0), 0), settings.currency)}
            </div>
            <div className="cf-metric__sub">Bills made under each sign-in</div>
          </button>
        </div>

        <div className="cf-table-wrap">
          <div className="cf-table-toolbar tk-toolbar">
            <input className="cf-search" aria-label="Search staff" placeholder="Search name, email or role..." value={staffQuery} onChange={(event) => setStaffQuery(event.target.value)} />
            {staffRoles.length > 1 ? (
              <div className="tk-cat-chips" role="group" aria-label="Role" style={{ margin: 0 }}>
                <button type="button" aria-pressed={!roleFilter} className={!roleFilter ? "is-active" : ""} onClick={() => setRoleFilter("")}>Everyone</button>
                {staffRoles.map((role) => <button type="button" key={role} aria-pressed={roleFilter === role} className={roleFilter === role ? "is-active" : ""} onClick={() => setRoleFilter(roleFilter === role ? "" : role)}>{role} <span className="tk-chipcount">{staff.filter((member) => member.role === role).length}</span></button>)}
              </div>
            ) : null}
          </div>
          <table className="cf-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Outlets</th>
                <th>Sales</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {visibleStaff.map((member) => {
                const rights = (member.permissions || []).map((permission) => PERMISSION_LABELS[permission]).filter(Boolean);
                return (
                <tr key={member.id} data-testid={`staff-row-${member.email}`} className={member.active ? "" : "tk-row-muted"}>
                  <td>
                    <div className="tk-person">
                      <span className="tk-avatar" aria-hidden="true">{String(member.name || "?").trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}</span>
                      <div>
                        <strong>{member.name}</strong>
                        <small>{member.email}</small>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{member.role}</div>
                    <div className="tk-subtle" title={rights.join(", ") || "No screens"}>
                      {member.role === "Owner" ? "Everything" : rights.length ? `${rights.length} ${rights.length === 1 ? "screen" : "screens"}` : "No screens yet"}
                    </div>
                  </td>
                  <td>
                    {(member.assigned_outlets || []).length ? (
                      <span>{member.assigned_outlets.map((outlet) => outlet.name).join(", ")}</span>
                    ) : (
                      <span className="tk-subtle">{member.role === "Owner" ? "All outlets" : "All outlets they can open"}</span>
                    )}
                  </td>
                  <td>
                    {Number(member.performance?.bills_count || 0) ? (
                      <>
                        <div className="cf-table__mono">{formatCurrency(member.performance?.total_sales || 0, settings.currency)}</div>
                        <div className="tk-subtle">{member.performance.bills_count} {Number(member.performance.bills_count) === 1 ? "bill" : "bills"}{member.performance?.last_bill_at ? ` · last ${new Date(member.performance.last_bill_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}</div>
                      </>
                    ) : <span className="tk-subtle">No sales yet</span>}
                  </td>
                  <td>
                    <span className={`cf-badge ${member.active ? "cf-badge--green" : "cf-badge--gray"}`}>{member.active ? "Active" : "Turned off"}</span>
                    {!member.profile_completed ? <div className="tk-subtle" style={{ marginTop: 4 }}>Profile incomplete</div> : null}
                  </td>
                  <td>
                    <div className="tk-rowactions">
                      <button className="cf-btn cf-btn--secondary cf-btn--small" onClick={() => openEdit(member)} type="button">Edit access</button>
                      <details className="tk-more">
                        <summary aria-label={`More actions for ${member.name}`}>•••</summary>
                        <div className="tk-more__menu">
                          <button type="button" onClick={() => navigate(`/staff/${member.id}/bio`)}>Profile</button>
                          <button type="button" onClick={() => navigate(`/staff/${member.id}/activity`)}>Activity</button>
                          <button type="button" className={member.active ? "is-danger" : ""} onClick={(event) => { event.currentTarget.closest("details").open = false; toggleStaffActive(member); }}>{member.active ? "Turn off sign-in" : "Turn sign-in back on"}</button>
                        </div>
                      </details>
                    </div>
                  </td>
                </tr>
                );
              })}
              {!visibleStaff.length ? (
                <tr><td colSpan="6" className="tk-subtle">{staff.length ? "No one matches this search." : "No staff yet. Add your team so each person signs in with their own account."}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <Dialog onOpenChange={setShowAddDialog} open={showAddDialog}>
          <DialogContent className="bg-white cf-dialog-content" style={{ maxWidth: 1180, width: "96vw" }}>
            <DialogHeader>
              <DialogTitle className="cf-dialog__title">Add Staff Member</DialogTitle>
            </DialogHeader>
            <form onSubmit={addStaff}>
              <div className="cf-dialog-scroll">
                <div className="cf-grid-2">
                  <div className="cf-field">
                    <label>Name</label>
                    <input className="cf-input" required value={formData.name} onChange={(event) => setFormData({ ...formData, name: event.target.value })} />
                  </div>
                  <div className="cf-field">
                    <label>Email</label>
                    <input className="cf-input" required type="email" value={formData.email} onChange={(event) => setFormData({ ...formData, email: event.target.value })} />
                  </div>
                </div>
                <div className="cf-grid-2">
                  <div className="cf-field">
                    <label>Phone</label>
                    <input className="cf-input" inputMode="numeric" maxLength={10} value={formData.phone} onChange={(event) => setFormData({ ...formData, phone: sanitizeTenDigitPhoneInput(event.target.value) })} />
                  </div>
                  <div className="cf-field">
                    <label>Password</label>
                    <input className="cf-input" required type="password" value={formData.password} onChange={(event) => setFormData({ ...formData, password: event.target.value })} />
                  </div>
                </div>
                <div className="cf-field">
                  <label>Role</label>
                  <select className="cf-select" value={formData.role} onChange={(event) => applyRoleDefaults(event.target.value)}>
                    {STAFF_ROLE_OPTIONS.map((role) => (
                      <option key={role} value={role}>{role}</option>
                    ))}
                  </select>
                </div>
                <div className="cf-field">
                  <label>Screen Rights</label>
                  {renderPermissionGrid(formData)}
                </div>
                <div className="cf-field">
                  <label>Outlet-wise Rights</label>
                  {renderOutletGrid(formData)}
                </div>
                <div className="cf-checkbox-row" style={{ marginBottom: 20 }}>
                  <label>
                    <input checked={formData.active} onChange={(event) => setFormData({ ...formData, active: event.target.checked })} type="checkbox" />
                    Active
                  </label>
                </div>
                <BioFields form={formData} setForm={setFormData} />
              </div>
              {addFormError ? (
                <div
                  className="cf-card"
                  style={{ borderColor: "var(--cf-red)", padding: "12px 14px", marginTop: 16, color: "var(--cf-red)", fontSize: 13 }}
                >
                  {addFormError}
                </div>
              ) : null}
              <DialogFooter className="cf-dialog-actions">
                <button className="cf-btn cf-btn--secondary" onClick={() => setShowAddDialog(false)} type="button">Cancel</button>
                <button className="cf-btn cf-btn--primary" type="submit">Add Staff</button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog onOpenChange={setShowInviteDialog} open={showInviteDialog}>
          <DialogContent className="bg-white cf-dialog-content" style={{ maxWidth: 620, width: "92vw" }}>
            <DialogHeader>
              <DialogTitle className="cf-dialog__title">Invite Staff Member</DialogTitle>
            </DialogHeader>
            <form onSubmit={createInvite}>
              <div className="cf-field">
                <label>Email</label>
                <input
                  className="cf-input"
                  onChange={(event) => setInviteForm((current) => ({ ...current, email: event.target.value }))}
                  required
                  type="email"
                  value={inviteForm.email}
                />
              </div>
              <div className="cf-field">
                <label>Role</label>
                <select
                  className="cf-select"
                  onChange={(event) => setInviteForm((current) => ({ ...current, role: event.target.value }))}
                  value={inviteForm.role}
                >
                  {STAFF_ROLE_OPTIONS.filter((role) => role !== "Owner").map((role) => (
                    <option key={role} value={role}>{role}</option>
                  ))}
                </select>
              </div>
              {inviteFormError ? (
                <div className="cf-card" style={{ borderColor: "var(--cf-red)", padding: "12px 14px", marginTop: 16, color: "var(--cf-red)", fontSize: 13 }}>
                  {inviteFormError}
                </div>
              ) : null}
              {inviteResult ? (
                <div className="cf-card cf-card--padded" style={{ marginTop: 16 }}>
                  <div className="cf-section-title">Invite Link</div>
                  <div className="cf-code-block">{inviteResult.invite_link}</div>
                  <button
                    className="cf-btn cf-btn--secondary cf-btn--full"
                    onClick={() => window.navigator.clipboard?.writeText(inviteResult.invite_link)}
                    type="button"
                  >
                    Copy Invite Link
                  </button>
                </div>
              ) : null}
              <DialogFooter className="cf-dialog-actions">
                <button className="cf-btn cf-btn--secondary" onClick={() => setShowInviteDialog(false)} type="button">Close</button>
                <button className="cf-btn cf-btn--primary" type="submit">Create Invite</button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog onOpenChange={() => setEditingStaff(null)} open={Boolean(editingStaff)}>
          <DialogContent className="bg-white cf-dialog-content" style={{ maxWidth: 1180, width: "96vw" }}>
            <DialogHeader>
              <DialogTitle className="cf-dialog__title">Edit Staff Rights</DialogTitle>
            </DialogHeader>
            {editingStaff ? (
              <form onSubmit={saveEdit}>
                <div className="cf-dialog-scroll">
                  <div className="cf-grid-2">
                    <div className="cf-field">
                      <label>Name</label>
                      <input className="cf-input" value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} />
                    </div>
                    <div className="cf-field">
                      <label>Phone</label>
                      <input className="cf-input" inputMode="numeric" maxLength={10} value={editForm.phone} onChange={(event) => setEditForm({ ...editForm, phone: sanitizeTenDigitPhoneInput(event.target.value) })} />
                    </div>
                  </div>
                  <div className="cf-field">
                    <label>Role</label>
                    <select className="cf-select" value={editForm.role} onChange={(event) => applyRoleDefaults(event.target.value, true)}>
                      {STAFF_ROLE_OPTIONS.map((role) => (
                        <option key={role} value={role}>{role}</option>
                      ))}
                    </select>
                  </div>
                  <div className="cf-field">
                    <label>Screen Rights</label>
                    {renderPermissionGrid(editForm, true)}
                  </div>
                  <div className="cf-field">
                    <label>Outlet-wise Rights</label>
                    {renderOutletGrid(editForm, true)}
                  </div>
                  <div className="cf-checkbox-row" style={{ marginBottom: 20 }}>
                    <label>
                      <input checked={editForm.active} onChange={(event) => setEditForm({ ...editForm, active: event.target.checked })} type="checkbox" />
                      Active
                    </label>
                  </div>
                  <BioFields form={editForm} setForm={setEditForm} />
                </div>
                {editFormError ? (
                  <div
                    className="cf-card"
                    style={{ borderColor: "var(--cf-red)", padding: "12px 14px", marginTop: 16, color: "var(--cf-red)", fontSize: 13 }}
                  >
                    {editFormError}
                  </div>
                ) : null}
                <DialogFooter className="cf-dialog-actions">
                  <button className="cf-btn cf-btn--secondary" onClick={() => setEditingStaff(null)} type="button">Cancel</button>
                  <button className="cf-btn cf-btn--primary" type="submit">Save Changes</button>
                </DialogFooter>
              </form>
            ) : null}
          </DialogContent>
        </Dialog>
      </div>
    </Layout>
  );
};

