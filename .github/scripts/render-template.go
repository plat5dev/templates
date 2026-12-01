// Command render-template copies a Plat5 plugin template directory and renders
// the files listed under `render:` in plat5.plugin.yml using Go's text/template
// with [[ ]] delimiters and a standard organization -> project context.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"text/template"
)

type KindInfo struct {
	Name            string
	Parent          string
	Child           string
	ChildCollection string
	Collection      string
	Path            string
	Label           string
	Plural          string
	IsRoot          bool
}

type TemplateContext struct {
	ProjectID           string
	ServiceName         string
	SecretBrand         string
	PermissionSeparator string
	Prompt              map[string]string
	Slot                string
	Selected            map[string]string
	Services            []string
	HasOperator         bool
	HasCustomerConsole  bool
	Kinds               []KindInfo
	KindNames           []string
	RootKind            KindInfo
	HasAuthorizer       bool
	ManagesRoles        bool
}

func (c *TemplateContext) Perm(parts ...string) string {
	return strings.Join(parts, c.PermissionSeparator)
}

func main() {
	srcDir := flag.String("src", "", "path to source template directory")
	dstDir := flag.String("dst", "", "path to destination directory")
	serviceName := flag.String("service-name", "example-service", "ServiceName template value")
	projectID := flag.String("project-id", "example-app", "ProjectID template value")
	managesRoles := flag.Bool("manages-roles", true, "ManagesRoles template value")
	permSep := flag.String("perm-sep", ":", "PermissionSeparator template value")
	flag.Parse()

	if *srcDir == "" || *dstDir == "" {
		fmt.Fprintln(os.Stderr, "usage: render-template -src <dir> -dst <dir>")
		os.Exit(2)
	}

	renderSet, err := parseRenderList(filepath.Join(*srcDir, "plat5.plugin.yml"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "read plat5.plugin.yml: %v\n", err)
		os.Exit(1)
	}

	orgKind := KindInfo{
		Name:            "organization",
		Parent:          "",
		Child:           "project",
		ChildCollection: "projects",
		Collection:      "orgs",
		Path:            "/orgs/{organization}",
		Label:           "Organization",
		Plural:          "Organizations",
		IsRoot:          true,
	}
	projKind := KindInfo{
		Name:            "project",
		Parent:          "organization",
		Child:           "",
		ChildCollection: "",
		Collection:      "projects",
		Path:            "/projects/{project}",
		Label:           "Project",
		Plural:          "Projects",
		IsRoot:          false,
	}

	ctx := &TemplateContext{
		ProjectID:           *projectID,
		ServiceName:         *serviceName,
		SecretBrand:         "plat5",
		PermissionSeparator: *permSep,
		Prompt:              map[string]string{},
		Slot:                "service",
		Selected:            map[string]string{},
		Services:            []string{*serviceName},
		HasOperator:         true,
		HasCustomerConsole:  true,
		Kinds:               []KindInfo{orgKind, projKind},
		KindNames:           []string{"organization", "project"},
		RootKind:            orgKind,
		HasAuthorizer:       !*managesRoles,
		ManagesRoles:        *managesRoles,
	}

	if err := os.RemoveAll(*dstDir); err != nil {
		fmt.Fprintf(os.Stderr, "clean dst: %v\n", err)
		os.Exit(1)
	}

	err = filepath.WalkDir(*srcDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(*srcDir, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(*dstDir, 0o755)
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == "dist") {
			return filepath.SkipDir
		}

		target := filepath.Join(*dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}

		info, err := d.Info()
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		if renderSet[relSlash] {
			raw, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			tmpl, err := template.New(relSlash).Delims("[[", "]]").Option("missingkey=error").Parse(string(raw))
			if err != nil {
				return fmt.Errorf("parse template %s: %w", relSlash, err)
			}
			var buf bytes.Buffer
			if err := tmpl.Execute(&buf, ctx); err != nil {
				return fmt.Errorf("execute template %s: %w", relSlash, err)
			}
			return os.WriteFile(target, buf.Bytes(), info.Mode().Perm())
		}

		return copyFile(path, target, info.Mode().Perm())
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "render %s: %v\n", *srcDir, err)
		os.Exit(1)
	}
}

// parseRenderList extracts the top-level `render:` YAML sequence from plat5.plugin.yml.
func parseRenderList(manifestPath string) (map[string]bool, error) {
	data, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, err
	}
	out := map[string]bool{}
	inRender := false
	for _, rawLine := range strings.Split(string(data), "\n") {
		line := strings.TrimRight(rawLine, "\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if !strings.HasPrefix(line, " ") && !strings.HasPrefix(line, "\t") {
			inRender = trimmed == "render:"
			continue
		}
		if inRender && strings.HasPrefix(trimmed, "- ") {
			item := strings.TrimSpace(strings.TrimPrefix(trimmed, "- "))
			item = strings.Trim(item, `"'`)
			if item != "" {
				out[filepath.ToSlash(item)] = true
			}
		}
	}
	return out, nil
}

func copyFile(src, dst string, mode fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}
