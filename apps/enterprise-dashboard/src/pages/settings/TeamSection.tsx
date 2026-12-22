import { ConfirmDialog } from '@funti3r/ui';
import { api, useAuthStore } from '@funti3r/web-core';
import { useEffect, useState } from 'react';
import { HiOutlineTrash, HiOutlineUserGroup } from 'react-icons/hi2';
import { toast } from 'sonner';
import { type CompanyInvite, type CompanyMember, getCompanyInvites, getCompanyMembers, removeCompanyMember } from '../../api/company.js';
import InviteLinkModal from '../../components/InviteLinkModal.js';
import { card, divider, sectionDesc, sectionTitle } from './styles.js';

/** The company's team: members and their roles, pending teammate invites, and removing someone. */
export function TeamSection(): JSX.Element {
  const user = useAuthStore((s) => s.user);

  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [myCompanyRole, setMyCompanyRole] = useState<string | null>(null);
  const [teamInvites, setTeamInvites] = useState<CompanyInvite[]>([]);
  const [teamInviteOpen, setTeamInviteOpen] = useState(false);
  const [teamInviteRole, setTeamInviteRole] = useState<'member' | 'admin'>('member');
  const [pendingRemove, setPendingRemove] = useState<CompanyMember | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);

  async function loadTeam(): Promise<void> {
    try {
      setLoadFailed(false);
      const { members: m, myRole } = await getCompanyMembers();
      setMembers(m);
      setMyCompanyRole(myRole);
    } catch {
      // No company yet is a normal answer (an empty list), so reaching here means the request failed.
      setLoadFailed(true);
    }
  }

  async function loadTeamInvites(): Promise<void> {
    try {
      setTeamInvites(await getCompanyInvites());
    } catch {
      // non-fatal — pending invites just won't show
    }
  }

  useEffect(() => {
    loadTeam();
  }, []);

  const canInviteTeam = myCompanyRole === 'owner' || myCompanyRole === 'admin';

  useEffect(() => {
    if (canInviteTeam) loadTeamInvites();
  }, [canInviteTeam]);

  async function createTeamInvite(email: string): Promise<string> {
    const { data } = await api.post<{ inviteUrl: string }>('/company/invites', {
      email,
      companyRole: teamInviteRole,
    });
    loadTeamInvites();
    return data.inviteUrl;
  }

  async function confirmRemoveMember(): Promise<void> {
    if (!pendingRemove) return;
    const member = pendingRemove;
    setPendingRemove(null);
    try {
      await removeCompanyMember(member.userId);
      setMembers((prev) => prev.filter((m) => m.userId !== member.userId));
      toast.success(`${member.email} removed from your team`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to remove teammate';
      toast.error(msg);
    }
  }

  return (
    <>
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <HiOutlineUserGroup size={18} style={{ color: 'var(--primary)' }} />
            <div style={sectionTitle}>Team</div>
          </div>
          {canInviteTeam && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => setTeamInviteOpen(true)}
              style={{ padding: '8px 16px', fontSize: '13px' }}
            >
              Invite Teammate
            </button>
          )}
        </div>
        <p style={sectionDesc}>People with access to this company's dashboard</p>

        {loadFailed ? (
          <p style={{ fontSize: '14px', color: 'var(--danger)' }}>
            Could not load your team. <button type="button" className="btn-secondary" onClick={() => void loadTeam()}>Try again</button>
          </p>
        ) : myCompanyRole === null && members.length === 0 ? (
          <p style={{ fontSize: '14px', color: 'var(--gray-600)' }}>
            Save your company details above first — you'll be able to invite teammates once your company profile is set up.
          </p>
        ) : (
          <>
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Joined</th>
                    {canInviteTeam && <th></th>}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    const isSelf = m.userId === user?.userId;
                    const canRemove = canInviteTeam && !isSelf && m.companyRole !== 'owner'
                      && !(myCompanyRole === 'admin' && m.companyRole === 'admin');
                    return (
                      <tr key={m.userId}>
                        <td>{m.email}</td>
                        <td style={{ textTransform: 'capitalize' }}>{m.companyRole}</td>
                        <td>{new Date(m.joinedAt).toLocaleDateString()}</td>
                        {canInviteTeam && (
                          <td>
                            {canRemove && (
                              <button
                                type="button"
                                onClick={() => setPendingRemove(m)}
                                title="Remove from team"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--gray-500)', padding: '4px' }}
                              >
                                <HiOutlineTrash size={16} />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {canInviteTeam && teamInvites.length > 0 && (
              <>
                <hr style={divider} />
                <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--gray-700)', marginBottom: '10px' }}>
                  Pending invites
                </div>
                <div className="table-responsive">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Expires</th>
                      </tr>
                    </thead>
                    <tbody>
                      {teamInvites.map((inv) => {
                        const expired = new Date(inv.expires_at).getTime() < Date.now();
                        return (
                          <tr key={inv.id}>
                            <td>{inv.email}</td>
                            <td style={{ textTransform: 'capitalize' }}>{inv.company_role}</td>
                            <td>{expired ? 'Expired' : new Date(inv.expires_at).toLocaleDateString()}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </div>


      <ConfirmDialog
        open={!!pendingRemove}
        title="Remove teammate"
        message={`Remove ${pendingRemove?.email} from your team? They will lose access to the Team page immediately.`}
        confirmLabel="Remove"
        danger
        onConfirm={confirmRemoveMember}
        onCancel={() => setPendingRemove(null)}
      />

      <InviteLinkModal
        open={teamInviteOpen}
        onClose={() => setTeamInviteOpen(false)}
        title="Invite Teammate"
        description="Enter your teammate's email. They'll receive a registration link pre-linked to your company."
        emailLabel="Email"
        emailPlaceholder="teammate@company.com"
        extraFields={
          <label>Role
            <select value={teamInviteRole} onChange={(e) => setTeamInviteRole(e.target.value as 'member' | 'admin')}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </label>
        }
        onSubmit={createTeamInvite}
      />
    </>
  );
}
