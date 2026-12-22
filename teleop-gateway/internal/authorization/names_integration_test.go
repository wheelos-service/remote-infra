package authorization

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"strings"
	"testing"
)

func TestPostgresUniqueUsername(t *testing.T) {
	s, db := managementTestStore(t)
	in := onboardingBootstrap(t, s)
	ctx := context.Background()
	register := func(name string) error {
		_, err := s.RegisterPerson(ctx, in.UserID, in.OrganizationID, in.Issuer, name, uuid.NewString())
		return err
	}
	if err := register(" PLATFORM operator "); !errors.Is(err, ErrUsernameTaken) {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, name := range []string{"Pending", " PENDING "} {
		go func() {
			_, err := s.CreateOnboarding(ctx, in.UserID, in.OrganizationID, OnboardingRequest{Kind: "person", Name: name, Role: RoleViewer, IdempotencyKey: uuid.NewString()}, make([]byte, 32))
			results <- err
		}()
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil || !errors.Is(second, ErrConflict) {
		t.Fatalf("concurrent reservations %v %v", first, second)
	}
	if err := register("pending"); !errors.Is(err, ErrUsernameTaken) {
		t.Fatal(err)
	}
	if _, err := db.Exec("DROP INDEX authz_user_name_key"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO authz_users(user_id,name,status) VALUES($1,' platform OPERATOR ','active')", uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err == nil || !strings.Contains(err.Error(), in.UserID) {
		t.Fatalf("migration conflict: %v", err)
	}
}

func TestPostgresUniqueOrganizationName(t *testing.T) {
	s, db := managementTestStore(t)
	in := onboardingBootstrap(t, s)
	ctx := context.Background()
	org, err := s.CreateOrganization(ctx, in.UserID, "", "  North  ")
	if err != nil || org.Name != "North" {
		t.Fatalf("%+v %v", org, err)
	}
	if _, err := s.DisableOrganization(ctx, in.UserID, org.OrganizationID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateOrganization(ctx, in.UserID, "", " north "); !errors.Is(err, ErrOrganizationNameTaken) {
		t.Fatal(err)
	}
	if _, err := db.Exec("DROP INDEX authz_org_name_key"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO authz_organizations(org_id,name,status) VALUES($1,' NORTH ','active')", uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err == nil || !strings.Contains(err.Error(), org.OrganizationID) {
		t.Fatalf("migration conflict: %v", err)
	}
}
