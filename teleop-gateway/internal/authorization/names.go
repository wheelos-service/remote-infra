package authorization

import (
	"context"
	"database/sql"
	"fmt"
)

// Empty legacy names are absent, not claims on a name. An unbound invitation
// owns its name until expiry or atomic transfer to the user at binding.
const pendingPerson = "kind='person' AND user_id IS NULL AND error_code<>'REGISTRATION_EXPIRED'"
const usernameOwners = "SELECT user_id AS id,name FROM authz_users UNION ALL SELECT operation_id,name FROM authz_onboarding_operations WHERE " + pendingPerson
const nameKey = "lower(btrim(name, E' \\t\\n\\r\\f\\013'))"

var ErrUsernameTaken = fmt.Errorf("用户名已被使用，请更换用户名: %w", ErrConflict)

func migrateNames(ctx context.Context, tx *sql.Tx) error {
	var conflicts string
	err := tx.QueryRowContext(ctx, "SELECT string_agg(id::text,', ' ORDER BY id) FROM ("+usernameOwners+") names WHERE "+nameKey+"<>'' GROUP BY "+nameKey+" HAVING count(*)>1 LIMIT 1").Scan(&conflicts)
	if err == nil {
		return fmt.Errorf("resolve duplicate username before migration (user or operation IDs %s)", conflicts)
	}
	if err != sql.ErrNoRows {
		return err
	}
	for _, ddl := range []string{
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
