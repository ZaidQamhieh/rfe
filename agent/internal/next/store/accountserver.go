package store

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// The optional account-server role: the agent signs login assertions with its own Ed25519 key, kept in a file beside the database,
// and may pin one other server's public key. Member-side federated login is not implemented.

// AccountKeyFile is the signing key's file name in the data directory (PKCS#8 PEM, mode 0600).
const AccountKeyFile = "account-server.key"

// ErrAccountServerOff is returned when the signing key is requested while the role is off.
var ErrAccountServerOff = errors.New("account server role is off")

// accountKeyMu serialises key file creation within this process; across processes the link fails if the file already exists.
var accountKeyMu sync.Mutex

// AccountServer is this agent's own account-server role settings.
type AccountServer struct {
	Enabled bool
	// Name is the display name peers see; empty means "use the agent's own name".
	Name string
}

// AccountServer returns the role settings (off by default).
func (s *DB) AccountServer() (AccountServer, error) {
	var a AccountServer
	var en int
	err := s.db.QueryRow(`SELECT enabled,name FROM account_server WHERE id=1`).Scan(&en, &a.Name)
	if err == sql.ErrNoRows {
		return AccountServer{}, nil
	}
	a.Enabled = en != 0
	return a, err
}

// SetAccountServer turns the role on or off and sets its display name. Enabling first makes sure the signing
// key exists, so a failure to create it leaves the role off. Disabling keeps the key.
func (s *DB) SetAccountServer(enabled bool, name string) error {
	if enabled {
		if _, err := s.loadOrCreateAccountKey(); err != nil {
			return err
		}
	}
	_, err := s.db.Exec(`INSERT INTO account_server (id,enabled,name) VALUES (1,?,?)
ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, name=excluded.name`, b2i(enabled), name)
	return err
}

// AccountSigningKey returns the private key, or ErrAccountServerOff while the role is off.
func (s *DB) AccountSigningKey() (ed25519.PrivateKey, error) {
	cfg, err := s.AccountServer()
	if err != nil {
		return nil, err
	}
	if !cfg.Enabled {
		return nil, ErrAccountServerOff
	}
	return s.loadOrCreateAccountKey()
}

// loadOrCreateAccountKey reads the key file, creating it (mode 0600, written to a temp file and linked into
// place so a half-written key is never visible) when it does not exist yet.
func (s *DB) loadOrCreateAccountKey() (ed25519.PrivateKey, error) {
	if s.dir == "" {
		return nil, errors.New("account key needs a data directory")
	}
	accountKeyMu.Lock()
	defer accountKeyMu.Unlock()
	path := filepath.Join(s.dir, AccountKeyFile)
	key, err := readAccountKey(path)
	if err == nil {
		return key, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	priv, tmpName, err := newAccountKeyTemp(s.dir)
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmpName)
	if err := os.Link(tmpName, path); err != nil {
		if errors.Is(err, fs.ErrExist) { // another process created it first
			return readAccountKey(path)
		}
		return nil, fmt.Errorf("install account key: %w", err)
	}
	return priv, nil
}

// newAccountKeyTemp generates an Ed25519 key and writes it as PKCS#8 PEM to a new 0600 temp file in dir,
// returning the key and the file's name.
func newAccountKeyTemp(dir string) (ed25519.PrivateKey, string, error) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", fmt.Errorf("generate account key: %w", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, "", err
	}
	tmp, err := os.CreateTemp(dir, ".account-key-*") // created 0600
	if err != nil {
		return nil, "", fmt.Errorf("create account key: %w", err)
	}
	_, werr := tmp.Write(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	if serr := tmp.Sync(); werr == nil {
		werr = serr
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		_ = os.Remove(tmp.Name())
		return nil, "", fmt.Errorf("write account key: %w", werr)
	}
	return priv, tmp.Name(), nil
}

// readAccountKey parses the PEM key file. On Unix it refuses a file other users can read.
func readAccountKey(path string) (ed25519.PrivateKey, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("account key %s is readable by other users (mode %v); chmod 600 it", path, info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, fmt.Errorf("account key %s is not PEM", path)
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("account key %s: %w", path, err)
	}
	key, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("account key %s is not Ed25519", path)
	}
	return key, nil
}

// TrustedAccountServer is the one account server whose key this agent has pinned.
type TrustedAccountServer struct {
	Name        string
	PublicKey   string // standard base64 of the raw 32-byte Ed25519 public key
	Fingerprint string // security.KeyFingerprint of PublicKey
	Created     time.Time
}

// SetTrustedAccountServer pins the server's public key (standard base64), replacing any earlier pin.
func (s *DB) SetTrustedAccountServer(name, publicKeyB64 string) (TrustedAccountServer, error) {
	raw, err := base64.StdEncoding.DecodeString(publicKeyB64)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return TrustedAccountServer{}, errors.New("account server key must be a base64 Ed25519 public key")
	}
	name = strings.TrimSpace(name)
	fp := security.KeyFingerprint(ed25519.PublicKey(raw))
	now := time.Now().Unix()
	if _, err := s.db.Exec(`INSERT INTO trusted_account_server (id,name,public_key,fingerprint,created) VALUES (1,?,?,?,?)
ON CONFLICT(id) DO UPDATE SET name=excluded.name, public_key=excluded.public_key,
fingerprint=excluded.fingerprint, created=excluded.created`, name, publicKeyB64, fp, now); err != nil {
		return TrustedAccountServer{}, err
	}
	return TrustedAccountServer{Name: name, PublicKey: publicKeyB64, Fingerprint: fp, Created: time.Unix(now, 0)}, nil
}

// TrustedAccountServer returns the pinned account server, or (nil,nil) when none is pinned.
func (s *DB) TrustedAccountServer() (*TrustedAccountServer, error) {
	var t TrustedAccountServer
	var created int64
	err := s.db.QueryRow(`SELECT name,public_key,fingerprint,created FROM trusted_account_server WHERE id=1`).
		Scan(&t.Name, &t.PublicKey, &t.Fingerprint, &created)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	t.Created = time.Unix(created, 0)
	return &t, nil
}

// RemoveTrustedAccountServer forgets the pinned server.
func (s *DB) RemoveTrustedAccountServer() error {
	_, err := s.db.Exec(`DELETE FROM trusted_account_server WHERE id=1`)
	return err
}

// AccountEpochFor returns the current account epoch together with whether login account username still
// exists, read in one statement so the pair is consistent.
func (s *DB) AccountEpochFor(username string) (epoch int64, ok bool, err error) {
	err = s.db.QueryRow(`SELECT COALESCE((SELECT epoch FROM account_epoch WHERE id=1), 0)
WHERE EXISTS(SELECT 1 FROM users WHERE username=?)`, username).Scan(&epoch)
	if err == sql.ErrNoRows {
		return 0, false, nil
	}
	return epoch, err == nil, err
}

// bumpAccountEpochTx raises the account epoch within the given transaction.
func bumpAccountEpochTx(tx *sql.Tx) error {
	_, err := tx.Exec(`INSERT INTO account_epoch (id,epoch) VALUES (1,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1`)
	return err
}
