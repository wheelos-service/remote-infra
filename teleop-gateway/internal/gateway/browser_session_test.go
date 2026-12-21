package gateway

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

func TestBrowserSession(t *testing.T) {
	const origin = "https://console.example"
	var rotations atomic.Int32
	issuer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("client_id") != "browser" || r.URL.Path != "/api/login/oauth/access_token" {
			t.Error("wrong provider request")
		}
		switch r.FormValue("grant_type") {
		case "authorization_code":
			if r.FormValue("redirect_uri") != origin+"/" || r.FormValue("code_verifier") != strings.Repeat("a", 43) {
				t.Error("PKCE mismatch")
			}
			w.Write([]byte(`{"access_token":"first-access","refresh_token":"private-refresh"}`))
		case "refresh_token":
			if r.FormValue("refresh_token") != "private-refresh" || rotations.Add(1) != 1 {
				t.Error("duplicate or invalid refresh")
			}
			w.Write([]byte(`{"access_token":"next-access","refresh_token":"next-refresh"}`))
		default:
			t.Error("unexpected grant")
		}
	}))
	defer issuer.Close()
	old := authenticator
	defer func() { authenticator = old }()
	var denied atomic.Bool
	authenticator = diagnosticAuthenticator(func(ctx context.Context, raw string) (*UserClaims, error) {
		if denied.Load() {
			return nil, ErrInvalidToken
		}
		expiry := time.Now().Add(7 * 24 * time.Hour)
		if raw == "first-access" {
			expiry = time.Now().Add(20 * time.Second)
		}
		return &UserClaims{Name: "alice", Scopes: []string{"teleop:observe"}, Audiences: []string{"browser"}, accessExpiry: expiry}, nil
	})
	server := miniredis.RunT(t)
	db := redis.NewClient(&redis.Options{Addr: server.Addr()})
	defer db.Close()
	block, _ := aes.NewCipher(make([]byte, 32))
	aead, _ := cipher.NewGCM(block)
	mux := http.NewServeMux()
	registerBrowserSessions(mux, &OnboardingService{config: onboardingConfig{ConsoleURL: origin, CasdoorURL: issuer.URL}, aead: aead, providerHTTP: issuer.Client()}, db, "browser")
	var cookie *http.Cookie
	request := func(method, path, source string, status int) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(`{"code":"test","code_verifier":"`+strings.Repeat("a", 43)+`"}`))
		req.Header.Set("Origin", source)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status || strings.Contains(w.Body.String(), "refresh") || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("unexpected response %d for %s", w.Code, path)
		}
		return w
	}
	const restore = sessionPath + "/restore"
	request("POST", sessionPath, "", 403)
	request("POST", restore, origin, 401)
	cookie = request("POST", sessionPath, origin, 200).Result().Cookies()[0]
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode || cookie.MaxAge < 2591998 {
		t.Fatal("cookie policy")
	}
	key := server.Keys()[0]
	data, _ := server.Get(key)
	if strings.Contains(key, cookie.Value) || strings.Contains(data, "first-access") || strings.Contains(data, "private-refresh") {
		t.Fatal("plaintext session")
	}
	request("DELETE", sessionPath, "https://other.example", 403)
	server.FastForward(7 * 24 * time.Hour)
	ttl := server.TTL(key)
	var wg sync.WaitGroup
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := request("POST", restore, origin, 200)
			if !strings.Contains(w.Body.String(), "next-access") || len(w.Result().Cookies()) != 0 {
				t.Error("rotation failed or cookie extended")
			}
		}()
	}
	wg.Wait()
	if rotations.Load() != 1 || server.TTL(key) != ttl {
		t.Fatal("rotation extended absolute lifetime")
	}
	denied.Store(true)
	request("POST", restore, origin, 401)
	denied.Store(false)
	server.FastForward(23*24*time.Hour + time.Second)
	request("POST", restore, origin, 401)
	cookie = request("POST", sessionPath, origin, 200).Result().Cookies()[0]
	if request("DELETE", sessionPath, origin, 204).Result().Cookies()[0].MaxAge >= 0 {
		t.Error("cookie retained")
	}
	request("POST", restore, origin, 401)
}
