package api

import (
	"net/http"
)

// pairLocksClear clears the lockout of one source, or of every source when the
// body names none. Local only.
func (s *Server) pairLocksClear(w http.ResponseWriter, r *http.Request) error {
	c, err := callOf(r)
	if err != nil {
		return err
	}
	var body struct {
		Source string `json:"source"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			return err
		}
	}
	n, err := s.cfg.Pairing.ClearLocks(c.actor(), body.Source)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, struct {
		Cleared int `json:"cleared"`
	}{n})
	return nil
}

// pairApproveCode approves the waiting request whose match code was typed at
// the computer. Local only.
func (s *Server) pairApproveCode(w http.ResponseWriter, r *http.Request) error {
	c, err := callOf(r)
	if err != nil {
		return err
	}
	var body struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	}
	if err := decodeJSON(r, &body); err != nil {
		return err
	}
	id, err := s.cfg.Pairing.ApproveTyped(c.actor(), body.ID, body.Code)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, struct {
		ID string `json:"id"`
	}{id})
	return nil
}

// pairingQRClose closes the live QR secret. Local only. It answers 204 whether
// or not a QR was live.
func (s *Server) pairingQRClose(w http.ResponseWriter, r *http.Request) error {
	c, err := callOf(r)
	if err != nil {
		return err
	}
	if _, err := s.cfg.Pairing.InvalidateQR(c.actor()); err != nil {
		return err
	}
	writeNoContent(w)
	return nil
}
