package gateway

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

const browserLifetime = 30 * 24 * time.Hour
const browserCookie = "__Secure-teleop-session"
const sessionPath = "/api/auth/session"

type browserSession struct {
	Access      string
	Refresh     string
	Subject     string
	AccessUntil time.Time
	Until       time.Time
}

type browserSessions struct {
	provider         *OnboardingService
	db               redis.UniversalClient
	origin, clientID string
	// Managed authorization admits one Gateway. Serialize rotation and deletion
	// per session without keeping a growing map of locks.
	locks [256]sync.Mutex
}

func registerBrowserSessions(mux *http.ServeMux, provider *OnboardingService, db redis.UniversalClient, clientID string) {
	s := &browserSessions{
		provider: provider, db: db,
		origin:   strings.TrimRight(provider.config.ConsoleURL, "/"),
		clientID: strings.TrimSpace(strings.Split(clientID, ",")[0]),
	}
	for _, pattern := range []string{"POST " + sessionPath, "POST " + sessionPath + "/restore", "DELETE " + sessionPath} {
		mux.HandleFunc(pattern, s.handle)
	}
}

func (s *browserSessions) exchange(ctx context.Context, form url.Values, session *browserSession) int {
	form.Set("client_id", s.clientID)
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(s.provider.config.CasdoorURL, "/")+"/api/login/oauth/access_token", strings.NewReader(form.Encode()))
	if err != nil {
		return 503
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := s.provider.providerHTTP.Do(req)
	if err != nil {
		return 503
	}
	defer res.Body.Close()
	var reply struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Error   string `json:"error"`
	}
	if res.StatusCode >= 500 || res.StatusCode == 429 || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&reply) != nil {
		return 503
	}
	if res.StatusCode != 200 || reply.Error != "" || reply.Access == "" || reply.Refresh == "" {
		return 401
	}
	session.Access, session.Refresh = reply.Access, reply.Refresh
	return 0
}

func (s *browserSessions) load(ctx context.Context, key string, session *browserSession) int {
	data, err := s.db.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return 401
	}
	if err != nil {
		return 503
	}
	aead := s.provider.aead
	n := aead.NonceSize()
	if len(data) < n {
		return 401
	}
	raw, err := aead.Open(nil, data[:n], data[n:], []byte(key))
	if err != nil || json.Unmarshal(raw, session) != nil || !time.Now().Before(session.Until) {
		return 401
	}
	return 0
}

func (s *browserSessions) save(ctx context.Context, key string, session browserSession, login bool) error {
	aead := s.provider.aead
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	raw, err := json.Marshal(session)
	if err != nil {
		return err
	}
	data := aead.Seal(nonce, nonce, raw, []byte(key))
	args := redis.SetArgs{Mode: "XX", KeepTTL: true}
	if login {
		args = redis.SetArgs{Mode: "NX", ExpireAt: session.Until}
	}
	return s.db.SetArgs(ctx, key, data, args).Err()
}

func (s *browserSessions) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.origin == "" || r.Header.Get("Origin") != s.origin {
		w.WriteHeader(403)
		return
	}
	ctx := r.Context()
	cookie := &http.Cookie{Name: browserCookie, Path: sessionPath, HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode, MaxAge: -1}
	login := r.Method == "POST" && r.URL.Path == sessionPath
	var id string
	if login {
		var err error
		id, err = onboardingRandom()
		if err != nil {
			w.WriteHeader(503)
			return
		}
	} else if c, err := r.Cookie(browserCookie); err == nil {
		id = c.Value
	}
	digest := sha256.Sum256([]byte(id))
	key := fmt.Sprintf("teleop:browser:v1:%x", digest)
	lock := &s.locks[digest[0]]
	lock.Lock()
	defer lock.Unlock()
	if r.Method == "DELETE" {
		if id != "" && s.db.Del(ctx, key).Err() != nil {
			w.WriteHeader(503)
			return
		}
		http.SetCookie(w, cookie)
		w.WriteHeader(204)
		return
	}
	if id == "" {
		w.WriteHeader(401)
		return
	}
	var session browserSession
	var form url.Values
	if login {
		var input struct {
			Code     string `json:"code"`
			Verifier string `json:"code_verifier"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&input) != nil || input.Code == "" || len(input.Verifier) < 43 || len(input.Verifier) > 128 {
			w.WriteHeader(400)
			return
		}
		form = url.Values{"grant_type": {"authorization_code"}, "code": {input.Code}, "code_verifier": {input.Verifier}, "redirect_uri": {s.origin + "/"}}
		session.Until = time.Now().Add(browserLifetime)
	} else {
		if status := s.load(ctx, key, &session); status != 0 {
			w.WriteHeader(status)
			return
		}
		if time.Until(session.AccessUntil) <= time.Minute {
			form = url.Values{"grant_type": {"refresh_token"}, "refresh_token": {session.Refresh}}
		}
	}
	if form != nil {
		if status := s.exchange(ctx, form, &session); status != 0 {
			w.WriteHeader(status)
			return
		}
	}
	claims, err := authenticator.Authenticate(ctx, session.Access)
	if err != nil || claims == nil || !claims.accessExpiry.After(time.Now()) ||
		!hasScope(claims.Scopes, "teleop:observe") || !audienceAllowed(claims.Audiences, []string{s.clientID}) ||
		(!login && session.Subject != claims.Name) {
		w.WriteHeader(401)
		return
	}
	session.Subject, session.AccessUntil = claims.Name, claims.accessExpiry
	if managedRuntime != nil {
		release, err := managedRuntime.authorizeRequest(r, claims)
		if err != nil {
			writeManagedError(w, r, err)
			return
		}
		defer release()
	}
	if !time.Now().Before(session.Until) {
		w.WriteHeader(401)
		return
	}
	if form != nil {
		if err := s.save(ctx, key, session, login); err != nil {
			w.WriteHeader(503)
			return
		}
	}
	if login {
		cookie.Value = id
		cookie.MaxAge = int(time.Until(session.Until).Seconds())
		cookie.Expires = session.Until
		http.SetCookie(w, cookie)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": session.Access, "operator": claims,
		"expires_in":         int(time.Until(session.AccessUntil).Seconds()),
		"session_expires_in": int(time.Until(session.Until).Seconds()),
	})
}
