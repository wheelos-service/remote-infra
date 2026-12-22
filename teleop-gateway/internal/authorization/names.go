package authorization

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// Empty legacy names are absent, not claims on a name. An unbound invitation
// owns its name until expiry or atomic transfer to the user at binding.
const pendingPerson = "kind='person' AND user_id IS NULL AND error_code<>'REGISTRATION_EXPIRED'"
const usernameOwners = "SELECT user_id AS id,name FROM authz_users UNION ALL SELECT operation_id,name FROM authz_onboarding_operations WHERE " + pendingPerson

// Match strings.TrimSpace for legacy values as well as new writes.
const nameKey = `lower(btrim(name, E' \t\n\r\f\013\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000'))`

var ErrUsernameTaken = fmt.Errorf("用户名已被使用，请更换用户名: %w", ErrConflict)

var ErrOrganizationNameTaken = fmt.Errorf("组织名称已被使用，请更换名称: %w", ErrConflict)

const organizationOwners = "SELECT org_id AS id,name FROM authz_organizations"

func checkNameConflicts(ctx context.Context, tx *sql.Tx, owners, kind string) error {
	var conflicts string
	err := tx.QueryRowContext(ctx, "SELECT string_agg(id::text,', ' ORDER BY id) FROM ("+owners+") names WHERE "+nameKey+"<>'' GROUP BY "+nameKey+" HAVING count(*)>1 LIMIT 1").Scan(&conflicts)
	if err == nil {
		return fmt.Errorf("resolve duplicate %s before migration (record IDs %s)", kind, conflicts)
	}
	if err != sql.ErrNoRows {
		return err
	}
	return nil
}

func migrateNames(ctx context.Context, tx *sql.Tx) error {
	if err := checkNameConflicts(ctx, tx, usernameOwners, "username"); err != nil {
		return err
	}
	if err := checkNameConflicts(ctx, tx, organizationOwners, "organization name"); err != nil {
		return err
	}
	for _, ddl := range []string{
		// Account changes are global and may occur without an organization membership.
		`CREATE TABLE IF NOT EXISTS authz_username_events (
            event_id BIGSERIAL PRIMARY KEY, user_id UUID NOT NULL REFERENCES authz_users(user_id),
            previous_name TEXT NOT NULL, name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
		"CREATE UNIQUE INDEX IF NOT EXISTS authz_org_name_key ON authz_organizations (" + nameKey + ") WHERE " + nameKey + "<>''",
		"CREATE UNIQUE INDEX IF NOT EXISTS authz_user_name_key ON authz_users (" + nameKey + ") WHERE " + nameKey + "<>''",
		"CREATE UNIQUE INDEX IF NOT EXISTS authz_pending_name_key ON authz_onboarding_operations (" + nameKey + ") WHERE " + pendingPerson,
	} {
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	return nil
}

// Both tables are checked in the same serializable transaction as the write.
func checkUsername(ctx context.Context, tx *sql.Tx, name, exceptUser string) error {
	var taken bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT FROM ("+usernameOwners+") names WHERE "+nameKey+"=lower($1) AND id::text<>$2)", name, exceptUser).Scan(&taken)
	if err != nil {
		return err
	}
	if taken {
		return ErrUsernameTaken
	}
	return nil
}

func (s *Store) RenameSelf(ctx context.Context, userID, name string) error {
	name = strings.TrimSpace(name)
	if !isCanonicalUUID(userID) || !validText(name, 200) {
		return ErrInvalidRegistration
	}
	tx, err := s.beginWriteTx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var previous string
	err = tx.QueryRowContext(ctx, "SELECT name FROM authz_users WHERE user_id=$1 AND status='active' FOR UPDATE", userID).Scan(&previous)
	if err == sql.ErrNoRows {
		return ErrInactiveLifecycle
	}
	if err != nil {
		return mutationError(err)
	}
	if err := checkUsername(ctx, tx, name, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE authz_users SET name=$2 WHERE user_id=$1", userID, name); err != nil {
		return mutationError(err)
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO authz_username_events(user_id,previous_name,name) VALUES($1,$2,$3)", userID, previous, name); err != nil {
		return err
	}
	return mutationError(tx.Commit())
}

func (s *Store) RenameOrganization(ctx context.Context, actor, orgID, name string) error {
	name = strings.TrimSpace(name)
	if !validText(name, 200) {
		return ErrInvalidRegistration
	}
	tx, version, err := s.managementTx(ctx, actor, orgID)
	if err != nil {
		return mutationError(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "UPDATE authz_organizations SET name=$2 WHERE org_id=$1 AND status='active'", orgID, name); err != nil {
		return mutationError(err)
	}
	return commitManagement(ctx, tx, version, actor, orgID, "", "organization_renamed", Organization{OrganizationID: orgID, Name: name})
}

func (s *Store) RenameVehicle(ctx context.Context, actor, orgID, id, name string) error {
	name = strings.TrimSpace(name)
	if !validVehicleID(id) || id == "*" || !validText(name, 200) {
		return ErrInvalidRegistration
	}
	tx, version, err := s.managementTx(ctx, actor, orgID)
	if err != nil {
		return mutationError(err)
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, "UPDATE authz_vehicles SET name=$3 WHERE org_id=$1 AND vehicle_id=$2 AND status='active'", orgID, id, name)
	if err != nil {
		return mutationError(err)
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrInactiveLifecycle
	}
	return commitManagement(ctx, tx, version, actor, orgID, "", "vehicle_renamed", map[string]string{"vehicle_id": id, "name": name})
}
