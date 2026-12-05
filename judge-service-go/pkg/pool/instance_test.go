package pool

import "testing"

func TestOwnedByThisInstance(t *testing.T) {
	t.Setenv("JUDGE_INSTANCE", "examportal-go-judge")
	cases := []struct {
		labels map[string]string
		want   bool
	}{
		{map[string]string{"managed-by": "judge-service", InstanceLabelKey: "examportal-go-judge"}, true},
		{map[string]string{"managed-by": "judge-service", InstanceLabelKey: "examportal-exam-sandbox"}, false},
		{map[string]string{"managed-by": "judge-service"}, true}, // from a judge before the label
	}
	for _, c := range cases {
		if got := OwnedByThisInstance(c.labels); got != c.want {
			t.Errorf("OwnedByThisInstance(%v) = %v, want %v", c.labels, got, c.want)
		}
	}
}

func TestSandboxCgroupParent(t *testing.T) {
	t.Setenv("JUDGE_SANDBOX_CGROUP_PARENT", "  judge-testing-deploy2.slice  ")
	if got := SandboxCgroupParent(); got != "judge-testing-deploy2.slice" {
		t.Fatalf("SandboxCgroupParent() = %q", got)
	}
	t.Setenv("JUDGE_SANDBOX_CGROUP_PARENT", "")
	if got := SandboxCgroupParent(); got != "" {
		t.Fatalf("SandboxCgroupParent() with empty setting = %q", got)
	}
}
