package db

import (
	"errors"
	"testing"
)

// 导入一条记录会展开为 root/subdomain/service/ip 多行写入。后续行失败时,
// savepoint 必须把本条记录已写入的行一起回滚,不能留下半套资产。
func TestAssetStoreRunInSavepoint(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()

	err := as.RunInTx(func(scoped *AssetStore) error {
		return scoped.RunInSavepoint(func(sp *AssetStore) error {
			if _, err := sp.UpsertIP(UpsertIPReq{IP: "203.0.113.77"}); err != nil {
				return err
			}
			return errors.New("later write failed")
		})
	})
	if err == nil {
		t.Fatal("savepoint should surface the write error")
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM assets WHERE ip=?1`, "203.0.113.77").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("rolled-back record left %d asset rows", n)
	}

	if err := as.RunInTx(func(scoped *AssetStore) error {
		return scoped.RunInSavepoint(func(sp *AssetStore) error {
			_, err := sp.UpsertIP(UpsertIPReq{IP: "203.0.113.78"})
			return err
		})
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.QueryRow(`SELECT count(*) FROM assets WHERE ip=?1`, "203.0.113.78").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("successful record assets = %d, want 1", n)
	}
}
